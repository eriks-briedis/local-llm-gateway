import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/logging/redact.js';

describe('redactSecrets', () => {
  it('redacts known secret-like field names', () => {
    const out = redactSecrets({
      OPENAI_API_KEY: 'sk-abc',
      AUTH_TOKEN: 'tok',
      SESSION_COOKIE: 'cookie',
      PASSWORD: 'p',
      SOME_SECRET: 's',
      keepThis: 'visible',
    }) as Record<string, string>;
    expect(out.OPENAI_API_KEY).toBe('[REDACTED]');
    expect(out.AUTH_TOKEN).toBe('[REDACTED]');
    expect(out.SESSION_COOKIE).toBe('[REDACTED]');
    expect(out.PASSWORD).toBe('[REDACTED]');
    expect(out.SOME_SECRET).toBe('[REDACTED]');
    expect(out.keepThis).toBe('visible');
  });

  it('recurses through nested objects and arrays', () => {
    const out = redactSecrets({
      nested: { TOKEN: 'x', other: 'ok' },
      arr: [{ key: 'public' }, { API_KEY: 'sk' }],
    }) as { nested: { TOKEN: string; other: string }; arr: { key?: string; API_KEY?: string }[] };
    expect(out.nested.TOKEN).toBe('[REDACTED]');
    expect(out.nested.other).toBe('ok');
    expect(out.arr[0].key).toBe('public');
    expect(out.arr[1].API_KEY).toBe('[REDACTED]');
  });

  it('leaves empty secret values alone', () => {
    const out = redactSecrets({ AUTH_TOKEN: '' }) as Record<string, string>;
    expect(out.AUTH_TOKEN).toBe('');
  });
});
