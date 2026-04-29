import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses safe local defaults', () => {
    const cfg = loadConfig({});
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(8787);
    expect(cfg.provider).toBe('mock');
    expect(cfg.globalMaxConcurrency).toBe(20);
  });

  it('rejects remote bind without explicit opt in', () => {
    expect(() => loadConfig({ HOST: '0.0.0.0' })).toThrow(/ALLOW_REMOTE_BIND/);
  });

  it('requires auth token for remote bind unless disabled', () => {
    expect(() => loadConfig({ HOST: '0.0.0.0', ALLOW_REMOTE_BIND: '1' })).toThrow(/AUTH_TOKEN/);
  });

  it('allows remote bind with auth token', () => {
    const cfg = loadConfig({ HOST: '0.0.0.0', ALLOW_REMOTE_BIND: '1', AUTH_TOKEN: 'test-token' });
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.authToken).toBe('test-token');
  });

  it('parses standalone Codex provider configuration', () => {
    const cfg = loadConfig({
      PROVIDER: 'standalone-codex',
      STANDALONE_CODEX_AUTH_FILE: '/tmp/local-gateway-codex-auth.json',
      STANDALONE_CODEX_BASE_URL: 'https://codex.example.test/api',
      STANDALONE_CODEX_MAX_CONCURRENCY: '3',
      STANDALONE_CODEX_REFRESH_IF_EXPIRING: '0',
      STANDALONE_CODEX_REFRESH_SKEW_SECONDS: '120',
    });

    expect(cfg.provider).toBe('standalone-codex');
    expect(cfg.standaloneCodexAuthFile).toBe('/tmp/local-gateway-codex-auth.json');
    expect(cfg.standaloneCodexBaseUrl).toBe('https://codex.example.test/api');
    expect(cfg.standaloneCodexMaxConcurrency).toBe(3);
    expect(cfg.standaloneCodexRefreshIfExpiring).toBe(false);
    expect(cfg.standaloneCodexRefreshSkewSeconds).toBe(120);
  });
});
