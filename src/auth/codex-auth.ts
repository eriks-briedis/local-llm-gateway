import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type CodexAuthPaths = {
  authFile: string;
  lockFile: string;
};

export type ResolveCodexAuthPathsOptions = {
  appName: string;
  homeEnvVar?: string;
  authFile?: string;
  env?: NodeJS.ProcessEnv;
};

function expandUser(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function defaultAppHome(appName: string): string {
  const safe = appName.trim() || 'codex-app';
  return path.join(os.homedir(), `.${safe}`);
}

function lockFileFor(authFile: string): string {
  const dir = path.dirname(authFile);
  const base = path.basename(authFile);
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  return path.join(dir, `${stem}.lock`);
}

export function resolveCodexAuthPaths(options: ResolveCodexAuthPathsOptions): CodexAuthPaths {
  const env = options.env ?? process.env;

  if (options.authFile) {
    const authFile = path.resolve(expandUser(options.authFile));
    return { authFile, lockFile: lockFileFor(authFile) };
  }

  const envHome = options.homeEnvVar ? (env[options.homeEnvVar] ?? '').trim() : '';
  const home = envHome ? path.resolve(expandUser(envHome)) : defaultAppHome(options.appName);
  const authFile = path.join(home, 'codex-auth.json');
  return { authFile, lockFile: lockFileFor(authFile) };
}

export type CodexAuthErrorCode =
  | 'codex_auth_missing'
  | 'codex_auth_invalid_shape'
  | 'codex_auth_missing_access_token'
  | 'codex_auth_missing_refresh_token'
  | 'codex_auth_lock_timeout'
  | 'codex_auth_refresh_failed'
  | 'codex_auth_device_flow_failed';

export class CodexAuthError extends Error {
  readonly code: CodexAuthErrorCode;
  readonly reloginRequired: boolean;

  constructor(message: string, options: { code: CodexAuthErrorCode; reloginRequired?: boolean }) {
    super(message);
    this.name = 'CodexAuthError';
    this.code = options.code;
    this.reloginRequired = Boolean(options.reloginRequired);
  }
}

export type CodexTokens = {
  access_token: string;
  refresh_token: string;
};

export type StoredCodexAuth = {
  tokens: CodexTokens;
  lastRefresh: string | null;
};

function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const LOCK_RETRY_MS = 50;
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;

export class CodexStandaloneAuthStore {
  readonly paths: CodexAuthPaths;

  constructor(paths: CodexAuthPaths) {
    this.paths = paths;
  }

  async withLock<T>(task: () => Promise<T>, options: { timeoutMs?: number } = {}): Promise<T> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    await fsp.mkdir(path.dirname(this.paths.lockFile), { recursive: true });

    const start = Date.now();
    let handle: fsp.FileHandle | null = null;
    while (true) {
      try {
        handle = await fsp.open(this.paths.lockFile, 'wx');
        break;
      } catch (err: any) {
        if (err && err.code === 'EEXIST') {
          if (Date.now() - start > timeoutMs) {
            throw new CodexAuthError('Timed out waiting for Codex auth lock.', {
              code: 'codex_auth_lock_timeout',
            });
          }
          await new Promise((r) => setTimeout(r, LOCK_RETRY_MS));
          continue;
        }
        throw err;
      }
    }
    try {
      return await task();
    } finally {
      try {
        if (handle) await handle.close();
      } finally {
        try {
          await fsp.unlink(this.paths.lockFile);
        } catch {
          /* lock already removed */
        }
      }
    }
  }

  async readTokens(): Promise<StoredCodexAuth> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.paths.authFile, 'utf8');
    } catch (err: any) {
      if (err && err.code === 'ENOENT') {
        throw new CodexAuthError(
          'No standalone Codex credentials stored. Run the standalone Codex login command.',
          { code: 'codex_auth_missing', reloginRequired: true },
        );
      }
      throw err;
    }

    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new CodexAuthError('Standalone Codex auth file is not valid JSON.', {
        code: 'codex_auth_invalid_shape',
        reloginRequired: true,
      });
    }

    const tokens = payload?.tokens;
    if (!tokens || typeof tokens !== 'object') {
      throw new CodexAuthError('Standalone Codex auth file is missing tokens.', {
        code: 'codex_auth_invalid_shape',
        reloginRequired: true,
      });
    }
    const accessToken = String(tokens.access_token ?? '').trim();
    if (!accessToken) {
      throw new CodexAuthError('Standalone Codex auth is missing access_token.', {
        code: 'codex_auth_missing_access_token',
        reloginRequired: true,
      });
    }
    const refreshToken = String(tokens.refresh_token ?? '').trim();
    if (!refreshToken) {
      throw new CodexAuthError('Standalone Codex auth is missing refresh_token.', {
        code: 'codex_auth_missing_refresh_token',
        reloginRequired: true,
      });
    }
    return {
      tokens: { access_token: accessToken, refresh_token: refreshToken },
      lastRefresh: typeof payload.last_refresh === 'string' ? payload.last_refresh : null,
    };
  }

  async saveTokens(
    tokens: CodexTokens,
    options: { lastRefresh?: string | null } = {},
  ): Promise<void> {
    await fsp.mkdir(path.dirname(this.paths.authFile), { recursive: true });
    const payload = {
      version: 1,
      auth_mode: 'chatgpt',
      tokens: {
        access_token: String(tokens.access_token ?? ''),
        refresh_token: String(tokens.refresh_token ?? ''),
      },
      last_refresh: options.lastRefresh ?? utcNowIso(),
    };
    const tmpPath = `${this.paths.authFile}.tmp`;
    await fsp.writeFile(tmpPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
    await fsp.chmod(tmpPath, 0o600);
    await fsp.rename(tmpPath, this.paths.authFile);
    try {
      await fsp.chmod(this.paths.authFile, 0o600);
    } catch {
      /* best effort on platforms without chmod semantics */
    }
  }

  authFileExists(): boolean {
    return fs.existsSync(this.paths.authFile);
  }
}

export const DEFAULT_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';
export const DEFAULT_CODEX_AUTH_ISSUER = 'https://auth.openai.com';
export const DEFAULT_CODEX_OAUTH_TOKEN_URL = `${DEFAULT_CODEX_AUTH_ISSUER}/oauth/token`;
export const DEFAULT_CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const DEFAULT_CODEX_OAUTH_REDIRECT_URI = `${DEFAULT_CODEX_AUTH_ISSUER}/deviceauth/callback`;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;
export type PrintFn = (message: string) => void;
export type SleepFn = (ms: number) => Promise<void>;

export type CodexDeviceCodeLoginOptions = {
  baseUrl?: string;
  authIssuer?: string;
  tokenUrl?: string;
  clientId?: string;
  redirectUri?: string;
  openBrowser?: boolean;
  printFn?: PrintFn;
  sleepFn?: SleepFn;
  fetchFn?: FetchLike;
  timeoutMs?: number;
  maxWaitMs?: number;
  openBrowserFn?: (url: string) => Promise<void> | void;
};

export type CodexDeviceCodeLoginResult = {
  tokens: CodexTokens;
  lastRefresh: string;
  baseUrl: string;
  source: 'device-code';
};

async function readJsonOrThrow(res: Response, label: string): Promise<any> {
  const text = await res.text();
  if (!res.ok) {
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    const errCode = parsed && typeof parsed === 'object' ? String(parsed.error ?? '') : '';
    throw new CodexAuthError(`Codex ${label} failed (HTTP ${res.status}${errCode ? `: ${errCode}` : ''}).`, {
      code: 'codex_auth_device_flow_failed',
    });
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new CodexAuthError(`Codex ${label} returned non-JSON body.`, {
      code: 'codex_auth_device_flow_failed',
    });
  }
}

export async function codexDeviceCodeLogin(
  options: CodexDeviceCodeLoginOptions = {},
): Promise<CodexDeviceCodeLoginResult> {
  const baseUrl = (options.baseUrl ?? DEFAULT_CODEX_BASE_URL).replace(/\/$/, '');
  const authIssuer = (options.authIssuer ?? DEFAULT_CODEX_AUTH_ISSUER).replace(/\/$/, '');
  const tokenUrl = options.tokenUrl ?? DEFAULT_CODEX_OAUTH_TOKEN_URL;
  const clientId = options.clientId ?? DEFAULT_CODEX_OAUTH_CLIENT_ID;
  const redirectUri = options.redirectUri ?? DEFAULT_CODEX_OAUTH_REDIRECT_URI;
  const printFn = options.printFn ?? ((msg) => process.stdout.write(`${msg}\n`));
  const sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchLike);
  const maxWaitMs = options.maxWaitMs ?? 15 * 60 * 1000;

  if (!fetchFn) {
    throw new CodexAuthError('No fetch implementation available for Codex device-code flow.', {
      code: 'codex_auth_device_flow_failed',
    });
  }

  const userCodeRes = await fetchFn(`${authIssuer}/api/accounts/deviceauth/usercode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: clientId }),
  });
  const userCodePayload = await readJsonOrThrow(userCodeRes, 'device-code request');

  const userCode = String(userCodePayload.user_code ?? '');
  const deviceAuthId = String(userCodePayload.device_auth_id ?? '');
  const intervalSeconds = Math.max(1, Number(userCodePayload.interval ?? 5));
  const verificationUri = String(
    userCodePayload.verification_uri_complete ?? userCodePayload.verification_uri ?? `${authIssuer}/codex/device`,
  );

  if (!userCode || !deviceAuthId) {
    throw new CodexAuthError('Codex device-code response is missing required fields.', {
      code: 'codex_auth_device_flow_failed',
    });
  }

  printFn(`Open this URL in your browser to authorize Codex: ${verificationUri}`);
  printFn(`If prompted for a code, enter: ${userCode}`);
  if (options.openBrowser && options.openBrowserFn && verificationUri) {
    try { await options.openBrowserFn(verificationUri); } catch { /* best-effort */ }
  }

  const startedAt = Date.now();
  let authorizationCode = '';
  let codeVerifier = '';

  while (true) {
    if (Date.now() - startedAt > maxWaitMs) {
      throw new CodexAuthError('Codex device-code login timed out waiting for user.', {
        code: 'codex_auth_device_flow_failed',
      });
    }
    await sleepFn(intervalSeconds * 1000);

    const pollRes = await fetchFn(`${authIssuer}/api/accounts/deviceauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }),
    });

    if (pollRes.status === 202 || pollRes.status === 403 || pollRes.status === 404) {
      continue;
    }
    const pollPayload = await readJsonOrThrow(pollRes, 'device-code poll');
    if (pollPayload.status === 'authorization_pending' || pollPayload.error === 'authorization_pending') {
      continue;
    }
    if (pollPayload.status === 'slow_down' || pollPayload.error === 'slow_down') {
      await sleepFn(intervalSeconds * 1000);
      continue;
    }
    authorizationCode = String(pollPayload.authorization_code ?? '');
    codeVerifier = String(pollPayload.code_verifier ?? '');
    if (authorizationCode) break;
    throw new CodexAuthError('Codex device-code poll returned unexpected payload.', {
      code: 'codex_auth_device_flow_failed',
    });
  }

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: authorizationCode,
    code_verifier: codeVerifier,
    client_id: clientId,
    redirect_uri: redirectUri,
  });
  const tokenRes = await fetchFn(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
  });
  const tokenPayload = await readJsonOrThrow(tokenRes, 'token exchange');

  const accessToken = String(tokenPayload.access_token ?? '');
  const refreshToken = String(tokenPayload.refresh_token ?? '');
  if (!accessToken || !refreshToken) {
    throw new CodexAuthError('Codex token endpoint did not return access_token and refresh_token.', {
      code: 'codex_auth_device_flow_failed',
    });
  }

  return {
    tokens: { access_token: accessToken, refresh_token: refreshToken },
    lastRefresh: utcNowIso(),
    baseUrl,
    source: 'device-code',
  };
}

export const CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 5 * 60;

export function codexAccessTokenIsExpiring(
  accessToken: string,
  skewSeconds: number = CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS,
): boolean {
  if (!accessToken || typeof accessToken !== 'string') return false;
  const parts = accessToken.split('.');
  if (parts.length < 2) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const exp = Number(payload?.exp ?? 0);
    if (!Number.isFinite(exp) || exp <= 0) return false;
    return exp <= Math.floor(Date.now() / 1000) + Math.floor(skewSeconds);
  } catch {
    return false;
  }
}

export type RefreshCodexOAuthOptions = {
  accessToken: string;
  refreshToken: string;
  tokenUrl?: string;
  clientId?: string;
  fetchFn?: FetchLike;
};

export type CodexRefreshResult = {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  lastRefresh: string;
};

const RELOGIN_OAUTH_ERRORS = new Set([
  'invalid_grant',
  'invalid_token',
  'refresh_token_reused',
  'invalid_request',
]);

export async function refreshCodexOAuthTokens(
  options: RefreshCodexOAuthOptions,
): Promise<CodexRefreshResult> {
  const tokenUrl = options.tokenUrl ?? DEFAULT_CODEX_OAUTH_TOKEN_URL;
  const clientId = options.clientId ?? DEFAULT_CODEX_OAUTH_CLIENT_ID;
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchLike);

  if (!fetchFn) {
    throw new CodexAuthError('No fetch implementation available for Codex token refresh.', {
      code: 'codex_auth_refresh_failed',
    });
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: options.refreshToken,
    client_id: clientId,
  });

  let res: Response;
  try {
    res = await fetchFn(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  } catch (err) {
    throw new CodexAuthError(
      `Codex token refresh request failed: ${err instanceof Error ? err.message : String(err)}`,
      { code: 'codex_auth_refresh_failed' },
    );
  }

  const text = await res.text();
  let payload: any = null;
  try { payload = text ? JSON.parse(text) : null; } catch { /* ignore */ }

  if (!res.ok) {
    const code = payload && typeof payload === 'object' ? String(payload.error ?? '') : '';
    const reloginRequired = RELOGIN_OAUTH_ERRORS.has(code);
    throw new CodexAuthError(
      `Codex token refresh failed (HTTP ${res.status}${code ? `: ${code}` : ''}).`,
      { code: 'codex_auth_refresh_failed', reloginRequired },
    );
  }

  const accessToken = String(payload?.access_token ?? '').trim();
  if (!accessToken) {
    throw new CodexAuthError('Codex token refresh did not return access_token.', {
      code: 'codex_auth_refresh_failed',
    });
  }
  const refreshToken = String(payload?.refresh_token ?? '').trim() || options.refreshToken;

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: typeof payload?.expires_in === 'number' ? payload.expires_in : undefined,
    lastRefresh: utcNowIso(),
  };
}

export type StandaloneCodexCredentials = {
  provider: 'openai-codex';
  base_url: string;
  api_key: string;
  source: 'standalone-codex-auth-store';
  last_refresh: string | null;
  auth_mode: 'chatgpt';
};

export type ResolveStandaloneCodexCredentialsOptions = {
  forceRefresh?: boolean;
  refreshIfExpiring?: boolean;
  refreshSkewSeconds?: number;
  baseUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  fetchFn?: FetchLike;
};

export async function resolveStandaloneCodexCredentials(
  store: CodexStandaloneAuthStore,
  options: ResolveStandaloneCodexCredentialsOptions = {},
): Promise<StandaloneCodexCredentials> {
  const baseUrl = (options.baseUrl ?? DEFAULT_CODEX_BASE_URL).replace(/\/$/, '');
  const refreshIfExpiring = options.refreshIfExpiring !== false;
  const skew = options.refreshSkewSeconds ?? CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS;

  let data = await store.readTokens();
  let accessToken = data.tokens.access_token;

  let shouldRefresh = Boolean(options.forceRefresh);
  if (!shouldRefresh && refreshIfExpiring) {
    shouldRefresh = codexAccessTokenIsExpiring(accessToken, skew);
  }

  if (shouldRefresh) {
    await store.withLock(async () => {
      data = await store.readTokens();
      accessToken = data.tokens.access_token;
      let refreshNow = Boolean(options.forceRefresh);
      if (!refreshNow && refreshIfExpiring) {
        refreshNow = codexAccessTokenIsExpiring(accessToken, skew);
      }
      if (!refreshNow) return;

      const refreshed = await refreshCodexOAuthTokens({
        accessToken,
        refreshToken: data.tokens.refresh_token,
        tokenUrl: options.tokenUrl,
        clientId: options.clientId,
        fetchFn: options.fetchFn,
      });

      const newTokens: CodexTokens = {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token,
      };
      await store.saveTokens(newTokens, { lastRefresh: refreshed.lastRefresh });
      data = { tokens: newTokens, lastRefresh: refreshed.lastRefresh };
      accessToken = refreshed.access_token;
    });
  }

  return {
    provider: 'openai-codex',
    base_url: baseUrl,
    api_key: accessToken,
    source: 'standalone-codex-auth-store',
    last_refresh: data.lastRefresh,
    auth_mode: 'chatgpt',
  };
}

export type LoginStandaloneCodexOptions = {
  paths: CodexAuthPaths;
  baseUrl?: string;
  authIssuer?: string;
  tokenUrl?: string;
  clientId?: string;
  redirectUri?: string;
  openBrowser?: boolean;
  openBrowserFn?: (url: string) => Promise<void> | void;
  printFn?: PrintFn;
  sleepFn?: SleepFn;
  fetchFn?: FetchLike;
  maxWaitMs?: number;
};

export async function loginStandaloneCodex(
  options: LoginStandaloneCodexOptions,
): Promise<StandaloneCodexCredentials> {
  const result = await codexDeviceCodeLogin({
    baseUrl: options.baseUrl,
    authIssuer: options.authIssuer,
    tokenUrl: options.tokenUrl,
    clientId: options.clientId,
    redirectUri: options.redirectUri,
    openBrowser: options.openBrowser,
    openBrowserFn: options.openBrowserFn,
    printFn: options.printFn,
    sleepFn: options.sleepFn,
    fetchFn: options.fetchFn,
    maxWaitMs: options.maxWaitMs,
  });

  const store = new CodexStandaloneAuthStore(options.paths);
  await store.withLock(async () => {
    await store.saveTokens(result.tokens, { lastRefresh: result.lastRefresh });
  });

  return resolveStandaloneCodexCredentials(store, {
    refreshIfExpiring: false,
    baseUrl: options.baseUrl,
    tokenUrl: options.tokenUrl,
    clientId: options.clientId,
    fetchFn: options.fetchFn,
  });
}

export type StandaloneCodexAuthStatus =
  | {
      configured: true;
      authFile: string;
      lastRefresh: string | null;
      accessTokenExpiring: boolean;
    }
  | {
      configured: false;
      authFile: string;
      errorCode: CodexAuthErrorCode;
      reloginRequired: boolean;
    };

export async function getStandaloneCodexAuthStatus(
  paths: CodexAuthPaths,
): Promise<StandaloneCodexAuthStatus> {
  const store = new CodexStandaloneAuthStore(paths);
  try {
    const data = await store.readTokens();
    return {
      configured: true,
      authFile: paths.authFile,
      lastRefresh: data.lastRefresh,
      accessTokenExpiring: codexAccessTokenIsExpiring(data.tokens.access_token),
    };
  } catch (err) {
    if (err instanceof CodexAuthError) {
      return {
        configured: false,
        authFile: paths.authFile,
        errorCode: err.code,
        reloginRequired: err.reloginRequired,
      };
    }
    throw err;
  }
}
