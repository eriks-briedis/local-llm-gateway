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

describe('bearer auth', () => {
  it('rejects requests without token when AUTH_TOKEN is set', async () => {
    const app = makeApp({ AUTH_TOKEN: 'secret' });
    const res = await app.inject({ method: 'POST', url: '/complete', payload: { prompt: 'hi' } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHORIZED');
  });

  it('accepts requests with correct bearer token', async () => {
    const app = makeApp({ AUTH_TOKEN: 'secret' });
    const res = await app.inject({
      method: 'POST',
      url: '/complete',
      headers: { authorization: 'Bearer secret' },
      payload: { prompt: 'hi' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toContain('Mock response');
  });

  it('skips auth check when AUTH_TOKEN is unset', async () => {
    const app = makeApp({});
    const res = await app.inject({ method: 'POST', url: '/complete', payload: { prompt: 'hi' } });
    expect(res.statusCode).toBe(200);
  });
});
