import { describe, expect, it } from 'vitest';
import type { Provider } from '../src/providers/Provider.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('ProviderScheduler', () => {
  it('respects provider maxConcurrency', async () => {
    let active = 0;
    let maxActive = 0;
    const provider: Provider = {
      name: 'test',
      mode: 'stateless-http',
      maxConcurrency: 2,
      async health() { return { ok: true }; },
      async complete() {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(20);
        active -= 1;
        return { text: 'ok', finishReason: 'stop' };
      },
    };
    const scheduler = new ProviderScheduler(new Map([['test', provider]]), 100);
    await Promise.all(Array.from({ length: 6 }, (_, i) => scheduler.execute('test', {
      requestId: `req_${i}`,
      prompt: 'x',
      responseFormat: 'text',
      timeoutMs: 1000,
    })));
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('does not let one provider block another', async () => {
    let slowActive = 0;
    let slowMax = 0;
    const slow: Provider = {
      name: 'slow',
      mode: 'single-flight',
      maxConcurrency: 1,
      async health() { return { ok: true }; },
      async complete() {
        slowActive += 1;
        slowMax = Math.max(slowMax, slowActive);
        await delay(50);
        slowActive -= 1;
        return { text: 'slow', finishReason: 'stop' };
      },
    };
    const fast: Provider = {
      name: 'fast',
      mode: 'stateless-http',
      maxConcurrency: 10,
      async health() { return { ok: true }; },
      async complete() { return { text: 'fast', finishReason: 'stop' }; },
    };
    const scheduler = new ProviderScheduler(new Map([['slow', slow], ['fast', fast]]), 100);
    const slowPromises = Array.from({ length: 4 }, (_, i) => scheduler.execute('slow', {
      requestId: `s_${i}`, prompt: 'x', responseFormat: 'text', timeoutMs: 1000,
    }));
    const fastResult = await scheduler.execute('fast', {
      requestId: 'f_0', prompt: 'x', responseFormat: 'text', timeoutMs: 1000,
    });
    expect(fastResult.text).toBe('fast');
    await Promise.all(slowPromises);
    expect(slowMax).toBe(1);
  });

  it('rejects when global queue is full', async () => {
    const provider: Provider = {
      name: 'p',
      mode: 'single-flight',
      maxConcurrency: 1,
      async health() { return { ok: true }; },
      async complete() { await delay(50); return { text: 'ok', finishReason: 'stop' }; },
    };
    const scheduler = new ProviderScheduler(new Map([['p', provider]]), 2);
    const a = scheduler.execute('p', { requestId: 'a', prompt: 'x', responseFormat: 'text', timeoutMs: 1000 });
    const b = scheduler.execute('p', { requestId: 'b', prompt: 'x', responseFormat: 'text', timeoutMs: 1000 });
    const c = scheduler.execute('p', { requestId: 'c', prompt: 'x', responseFormat: 'text', timeoutMs: 1000 });
    await expect(scheduler.execute('p', { requestId: 'd', prompt: 'x', responseFormat: 'text', timeoutMs: 1000 }))
      .rejects.toThrow(/queue is full/i);
    await Promise.all([a, b, c]);
  });
});
