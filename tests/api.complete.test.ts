import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { createProviders } from '../src/providers/registry.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

function makeApp(env: NodeJS.ProcessEnv = {}) {
  const config = loadConfig(env);
  const providers = createProviders(config);
  const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
  return buildServer({ config, providers, scheduler, startedAt: new Date() });
}

describe('POST /complete', () => {
  it('rejects missing prompt with BAD_REQUEST', async () => {
    const app = makeApp();
    const res = await app.inject({ method: 'POST', url: '/complete', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_REQUEST');
  });

  it('returns mock completion', async () => {
    const app = makeApp();
    const res = await app.inject({ method: 'POST', url: '/complete', payload: { prompt: 'Say hello' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toContain('Mock response');
  });

  it('rejects unknown provider', async () => {
    const app = makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/complete',
      payload: { prompt: 'hi', provider: 'no-such-provider' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('PROVIDER_UNAVAILABLE');
  });
});
