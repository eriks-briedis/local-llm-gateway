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
});
