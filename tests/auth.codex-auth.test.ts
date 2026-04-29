import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CodexAuthError,
  CodexStandaloneAuthStore,
  codexAccessTokenIsExpiring,
  DEFAULT_CODEX_AUTH_ISSUER,
  codexDeviceCodeLogin,
  getStandaloneCodexAuthStatus,
  loginStandaloneCodex,
  refreshCodexOAuthTokens,
  resolveCodexAuthPaths,
  resolveStandaloneCodexCredentials,
} from '../src/auth/codex-auth.js';

async function makeTmp(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'codex-auth-test-'));
}

describe('resolveCodexAuthPaths', () => {
  it('defaults to ~/.<app-name> when no env or explicit file is given', () => {
    const paths = resolveCodexAuthPaths({ appName: 'g2-scraper' });
    expect(paths.authFile).toBe(path.join(os.homedir(), '.g2-scraper', 'codex-auth.json'));
    expect(paths.lockFile).toBe(path.join(os.homedir(), '.g2-scraper', 'codex-auth.lock'));
  });

  it('uses homeEnvVar when present', () => {
    const tmp = path.join(os.tmpdir(), 'g2-home');
    const paths = resolveCodexAuthPaths({
      appName: 'g2-scraper',
      homeEnvVar: 'G2_SCRAPER_HOME',
      env: { G2_SCRAPER_HOME: tmp },
    });
    expect(paths.authFile).toBe(path.join(tmp, 'codex-auth.json'));
    expect(paths.lockFile).toBe(path.join(tmp, 'codex-auth.lock'));
  });

  it('honors an explicit authFile and derives a sibling lock file', () => {
    const explicit = path.join(os.tmpdir(), 'custom', 'tokens.json');
    const paths = resolveCodexAuthPaths({ appName: 'whatever', authFile: explicit });
    expect(paths.authFile).toBe(explicit);
    expect(paths.lockFile).toBe(path.join(os.tmpdir(), 'custom', 'tokens.lock'));
  });

  it('falls back to a safe app name when given an empty string', () => {
    const paths = resolveCodexAuthPaths({ appName: '   ' });
    expect(paths.authFile).toBe(path.join(os.homedir(), '.codex-app', 'codex-auth.json'));
  });
});

describe('CodexStandaloneAuthStore', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await makeTmp();
  });

  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('saves and reads tokens roundtrip', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'auth.json') });
    const store = new CodexStandaloneAuthStore(paths);

    await store.saveTokens(
      { access_token: 'at', refresh_token: 'rt' },
      { lastRefresh: '2026-04-29T00:00:00Z' },
    );
    const data = await store.readTokens();

    expect(data.tokens).toEqual({ access_token: 'at', refresh_token: 'rt' });
    expect(data.lastRefresh).toBe('2026-04-29T00:00:00Z');
  });

  it('writes auth file with 0600 permissions', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'auth.json') });
    const store = new CodexStandaloneAuthStore(paths);

    await store.saveTokens({ access_token: 'at', refresh_token: 'rt' });

    const stats = await fsp.stat(paths.authFile);
    const mode = stats.mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('raises CodexAuthError with codex_auth_missing when file is absent', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'missing.json') });
    const store = new CodexStandaloneAuthStore(paths);

    await expect(store.readTokens()).rejects.toMatchObject({
      code: 'codex_auth_missing',
      reloginRequired: true,
    });
  });

  it('rejects payload without tokens object', async () => {
    const file = path.join(tmp, 'auth.json');
    await fsp.writeFile(file, JSON.stringify({ version: 1 }));
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: file });
    const store = new CodexStandaloneAuthStore(paths);

    await expect(store.readTokens()).rejects.toMatchObject({
      code: 'codex_auth_invalid_shape',
      reloginRequired: true,
    });
  });

  it('rejects payload missing access_token', async () => {
    const file = path.join(tmp, 'auth.json');
    await fsp.writeFile(file, JSON.stringify({ tokens: { access_token: '', refresh_token: 'rt' } }));
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: file });
    const store = new CodexStandaloneAuthStore(paths);

    await expect(store.readTokens()).rejects.toMatchObject({
      code: 'codex_auth_missing_access_token',
      reloginRequired: true,
    });
  });

  it('rejects payload missing refresh_token', async () => {
    const file = path.join(tmp, 'auth.json');
    await fsp.writeFile(file, JSON.stringify({ tokens: { access_token: 'at', refresh_token: '' } }));
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: file });
    const store = new CodexStandaloneAuthStore(paths);

    await expect(store.readTokens()).rejects.toMatchObject({
      code: 'codex_auth_missing_refresh_token',
      reloginRequired: true,
    });
  });

  it('serializes concurrent writes via withLock', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'auth.json') });
    const store = new CodexStandaloneAuthStore(paths);
    const order: string[] = [];

    async function bump(label: string, delayMs: number): Promise<void> {
      await store.withLock(async () => {
        order.push(`${label}:in`);
        await new Promise((r) => setTimeout(r, delayMs));
        order.push(`${label}:out`);
      });
    }

    await Promise.all([bump('a', 30), bump('b', 10)]);

    expect(order).toEqual(['a:in', 'a:out', 'b:in', 'b:out']);
    expect(fs.existsSync(paths.lockFile)).toBe(false);
  });

  it('CodexAuthError exposes code and reloginRequired', () => {
    const err = new CodexAuthError('boom', { code: 'codex_auth_missing', reloginRequired: true });
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('codex_auth_missing');
    expect(err.reloginRequired).toBe(true);
    expect(err.message).toBe('boom');
  });
});

type FetchHandler = (url: string, init: RequestInit) => Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('codexDeviceCodeLogin', () => {
  it('walks the device-code flow and returns standalone tokens', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    let pollCount = 0;

    const fetchMock: FetchHandler = async (url, init) => {
      const bodyStr = typeof init.body === 'string' ? init.body : '';
      let parsed: any = null;
      try { parsed = bodyStr.startsWith('{') ? JSON.parse(bodyStr) : Object.fromEntries(new URLSearchParams(bodyStr)); } catch {}
      calls.push({ url, body: parsed });

      if (url.endsWith('/api/accounts/deviceauth/usercode')) {
        return jsonResponse(200, {
          user_code: 'ABCD-1234',
          device_auth_id: 'dev-id-1',
          interval: 1,
          verification_uri: 'https://chatgpt.com/codex/verify',
          verification_uri_complete: 'https://chatgpt.com/codex/verify?user_code=ABCD-1234',
        });
      }
      if (url.endsWith('/api/accounts/deviceauth/token')) {
        pollCount += 1;
        if (pollCount < 2) {
          return jsonResponse(202, { status: 'authorization_pending' });
        }
        return jsonResponse(200, {
          authorization_code: 'auth-code-xyz',
          code_verifier: 'verifier-xyz',
        });
      }
      if (url.endsWith('/oauth/token')) {
        return jsonResponse(200, {
          access_token: 'at',
          refresh_token: 'rt',
          token_type: 'Bearer',
          expires_in: 3600,
        });
      }
      throw new Error(`unexpected url ${url}`);
    };

    const printed: string[] = [];
    const result = await codexDeviceCodeLogin({
      openBrowser: false,
      printFn: (msg) => printed.push(msg),
      sleepFn: async () => {},
      fetchFn: fetchMock as any,
    });

    expect(result.source).toBe('device-code');
    expect(result.tokens.access_token).toBe('at');
    expect(result.tokens.refresh_token).toBe('rt');
    expect(result.lastRefresh).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const urls = calls.map((c) => c.url);
    expect(urls.filter((u) => u.endsWith('/api/accounts/deviceauth/usercode')).length).toBe(1);
    expect(urls.filter((u) => u.endsWith('/api/accounts/deviceauth/token')).length).toBe(2);
    expect(urls.filter((u) => u.endsWith('/oauth/token')).length).toBe(1);
    expect(calls[0].url).toBe(`${DEFAULT_CODEX_AUTH_ISSUER}/api/accounts/deviceauth/usercode`);
    expect(calls.find((c) => c.url.endsWith('/api/accounts/deviceauth/token'))?.body).toEqual({
      device_auth_id: 'dev-id-1',
      user_code: 'ABCD-1234',
    });
    expect(calls.find((c) => c.url.endsWith('/oauth/token'))?.body.redirect_uri)
      .toBe(`${DEFAULT_CODEX_AUTH_ISSUER}/deviceauth/callback`);

    expect(printed.some((m) => m.includes('ABCD-1234'))).toBe(true);
    expect(printed.some((m) => /at|rt/.test(m) && m.includes('access_token'))).toBe(false);
  });

  it('throws codex_auth_device_flow_failed when usercode endpoint errors', async () => {
    const fetchMock: FetchHandler = async () => jsonResponse(500, { error: 'boom' });
    await expect(
      codexDeviceCodeLogin({
        openBrowser: false,
        printFn: () => {},
        sleepFn: async () => {},
        fetchFn: fetchMock as any,
      }),
    ).rejects.toMatchObject({ code: 'codex_auth_device_flow_failed' });
  });

  it('throws codex_auth_device_flow_failed when polling returns access_denied', async () => {
    const fetchMock: FetchHandler = async (url) => {
      if (url.endsWith('/api/accounts/deviceauth/usercode')) {
        return jsonResponse(200, {
          user_code: 'X',
          device_auth_id: 'd',
          interval: 1,
          verification_uri: 'https://example.test',
        });
      }
      if (url.endsWith('/api/accounts/deviceauth/token')) {
        return jsonResponse(400, { error: 'access_denied' });
      }
      throw new Error('unexpected');
    };
    await expect(
      codexDeviceCodeLogin({
        openBrowser: false,
        printFn: () => {},
        sleepFn: async () => {},
        fetchFn: fetchMock as any,
      }),
    ).rejects.toMatchObject({ code: 'codex_auth_device_flow_failed' });
  });
});

function jwtWithExp(expSecondsFromNow: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expSecondsFromNow }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('codexAccessTokenIsExpiring', () => {
  it('returns false for a token with exp far in the future', () => {
    expect(codexAccessTokenIsExpiring(jwtWithExp(3600))).toBe(false);
  });

  it('returns true for a token whose exp is inside the skew window', () => {
    expect(codexAccessTokenIsExpiring(jwtWithExp(60), 300)).toBe(true);
  });

  it('returns true for an already-expired token', () => {
    expect(codexAccessTokenIsExpiring(jwtWithExp(-10))).toBe(true);
  });

  it('returns false for an undecodable token (treated as not-expiring)', () => {
    expect(codexAccessTokenIsExpiring('not-a-jwt')).toBe(false);
  });
});

describe('refreshCodexOAuthTokens', () => {
  it('exchanges refresh_token via OAuth and returns rotated tokens', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchMock: FetchHandler = async (url, init) => {
      const params = Object.fromEntries(new URLSearchParams(String(init.body ?? '')));
      calls.push({ url, body: params });
      return jsonResponse(200, { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 });
    };

    const result = await refreshCodexOAuthTokens({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      fetchFn: fetchMock as any,
    });

    expect(result.access_token).toBe('at-2');
    expect(result.refresh_token).toBe('rt-2');
    expect(calls[0].body.grant_type).toBe('refresh_token');
    expect(calls[0].body.refresh_token).toBe('rt-1');
  });

  it('keeps original refresh_token if the server omits a rotated one', async () => {
    const fetchMock: FetchHandler = async () =>
      jsonResponse(200, { access_token: 'at-2', expires_in: 3600 });

    const result = await refreshCodexOAuthTokens({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      fetchFn: fetchMock as any,
    });

    expect(result.access_token).toBe('at-2');
    expect(result.refresh_token).toBe('rt-1');
  });

  it('maps invalid_grant to relogin_required CodexAuthError', async () => {
    const fetchMock: FetchHandler = async () =>
      jsonResponse(400, { error: 'invalid_grant', error_description: 'gone' });

    await expect(
      refreshCodexOAuthTokens({
        accessToken: 'at',
        refreshToken: 'rt',
        fetchFn: fetchMock as any,
      }),
    ).rejects.toMatchObject({ code: 'codex_auth_refresh_failed', reloginRequired: true });
  });

  it('maps refresh_token_reused to relogin_required CodexAuthError', async () => {
    const fetchMock: FetchHandler = async () =>
      jsonResponse(400, { error: 'refresh_token_reused' });

    await expect(
      refreshCodexOAuthTokens({
        accessToken: 'at',
        refreshToken: 'rt',
        fetchFn: fetchMock as any,
      }),
    ).rejects.toMatchObject({ code: 'codex_auth_refresh_failed', reloginRequired: true });
  });

  it('maps generic 5xx to non-relogin CodexAuthError', async () => {
    const fetchMock: FetchHandler = async () =>
      jsonResponse(503, { error: 'server_error' });

    await expect(
      refreshCodexOAuthTokens({
        accessToken: 'at',
        refreshToken: 'rt',
        fetchFn: fetchMock as any,
      }),
    ).rejects.toMatchObject({ code: 'codex_auth_refresh_failed', reloginRequired: false });
  });
});

describe('resolveStandaloneCodexCredentials', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'codex-resolve-'));
  });

  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('returns existing access token without refresh when not expiring', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const store = new CodexStandaloneAuthStore(paths);
    const goodToken = jwtWithExp(3600);
    await store.saveTokens({ access_token: goodToken, refresh_token: 'rt' });

    const fetchFn = vi.fn();
    const creds = await resolveStandaloneCodexCredentials(store, { fetchFn: fetchFn as any });

    expect(creds.api_key).toBe(goodToken);
    expect(creds.provider).toBe('openai-codex');
    expect(creds.source).toBe('standalone-codex-auth-store');
    expect(creds.base_url).toBe('https://chatgpt.com/backend-api/codex');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refreshes when access token is expiring and persists rotated refresh token', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const store = new CodexStandaloneAuthStore(paths);
    const expiring = jwtWithExp(30);
    await store.saveTokens({ access_token: expiring, refresh_token: 'rt-1' });

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 }),
    );

    const creds = await resolveStandaloneCodexCredentials(store, { fetchFn: fetchMock as any });

    expect(creds.api_key).toBe('at-2');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const reread = await store.readTokens();
    expect(reread.tokens.access_token).toBe('at-2');
    expect(reread.tokens.refresh_token).toBe('rt-2');
  });

  it('forces refresh even when token is fresh', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const store = new CodexStandaloneAuthStore(paths);
    const fresh = jwtWithExp(3600);
    await store.saveTokens({ access_token: fresh, refresh_token: 'rt' });

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { access_token: 'at-2', refresh_token: 'rt', expires_in: 3600 }),
    );

    const creds = await resolveStandaloneCodexCredentials(store, {
      forceRefresh: true,
      fetchFn: fetchMock as any,
    });

    expect(creds.api_key).toBe('at-2');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('propagates relogin_required CodexAuthError when refresh fails with invalid_grant', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const store = new CodexStandaloneAuthStore(paths);
    const expiring = jwtWithExp(30);
    await store.saveTokens({ access_token: expiring, refresh_token: 'rt' });

    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(400, { error: 'invalid_grant' }),
    );

    await expect(
      resolveStandaloneCodexCredentials(store, { fetchFn: fetchMock as any }),
    ).rejects.toMatchObject({ code: 'codex_auth_refresh_failed', reloginRequired: true });
  });
});

describe('loginStandaloneCodex', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'codex-login-'));
  });

  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('drives the device-code flow and persists tokens to the standalone store', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    let pollCount = 0;

    const fetchMock = vi.fn(async (url: string, init: any) => {
      if (url.endsWith('/api/accounts/deviceauth/usercode')) {
        return jsonResponse(200, {
          user_code: 'CODE',
          device_auth_id: 'd',
          interval: 0,
          verification_uri: 'https://example.test/verify',
        });
      }
      if (url.endsWith('/api/accounts/deviceauth/token')) {
        pollCount += 1;
        if (pollCount < 2) return jsonResponse(202, { status: 'authorization_pending' });
        return jsonResponse(200, { authorization_code: 'ac', code_verifier: 'cv' });
      }
      if (url.endsWith('/oauth/token')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        if (params.get('grant_type') === 'authorization_code') {
          return jsonResponse(200, {
            access_token: jwtWithExp(3600),
            refresh_token: 'rt-fresh',
            expires_in: 3600,
          });
        }
        return jsonResponse(400, { error: 'invalid_request' });
      }
      throw new Error(`unexpected ${url}`);
    });

    const result = await loginStandaloneCodex({
      paths,
      printFn: () => {},
      sleepFn: async () => {},
      fetchFn: fetchMock as any,
    });

    expect(result.source).toBe('standalone-codex-auth-store');
    expect(result.api_key.startsWith('eyJ')).toBe(true);

    const store = new CodexStandaloneAuthStore(paths);
    const stored = await store.readTokens();
    expect(stored.tokens.refresh_token).toBe('rt-fresh');
    const mode = (await fsp.stat(paths.authFile)).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe('getStandaloneCodexAuthStatus', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'codex-status-'));
  });

  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('reports not configured when no auth file exists', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const status = await getStandaloneCodexAuthStatus(paths);
    expect(status.configured).toBe(false);
    expect(status.errorCode).toBe('codex_auth_missing');
    expect(status.reloginRequired).toBe(true);
  });

  it('reports configured plus expiring flag when access token is near expiry', async () => {
    const paths = resolveCodexAuthPaths({ appName: 'test', authFile: path.join(tmp, 'a.json') });
    const store = new CodexStandaloneAuthStore(paths);
    await store.saveTokens({ access_token: jwtWithExp(60), refresh_token: 'rt' });

    const status = await getStandaloneCodexAuthStatus(paths);
    expect(status.configured).toBe(true);
    expect(status.accessTokenExpiring).toBe(true);
    expect(status.authFile).toBe(paths.authFile);
  });
});
