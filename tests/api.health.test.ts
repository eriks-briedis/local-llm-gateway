import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { createProviders } from '../src/providers/registry.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

describe('GET /health', () => {
  it('returns service metadata', async () => {
    const config = loadConfig({});
    const providers = createProviders(config);
    const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
    const app = buildServer({ config, providers, scheduler, startedAt: new Date() });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe('local-llm-gateway');
  });

  it('exposes provider stats at /status', async () => {
    const config = loadConfig({});
    const providers = createProviders(config);
    const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
    const app = buildServer({ config, providers, scheduler, startedAt: new Date() });
    const res = await app.inject({ method: 'GET', url: '/status' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.providers.mock).toMatchObject({ mode: 'stateless-http' });
    expect(body.global).toMatchObject({
      running: 0, queued: 0, completed: 0, failed: 0, rejected: 0,
    });
  });
});
