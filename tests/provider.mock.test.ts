import { describe, expect, it } from 'vitest';
import { createMockProvider } from '../src/providers/mock.js';

describe('mock provider', () => {
  it('returns simple mock text', async () => {
    const provider = createMockProvider();
    const result = await provider.complete({
      requestId: 'req_test',
      prompt: 'Say hello',
      responseFormat: 'text',
      timeoutMs: 1000,
    });
    expect(result.text).toContain('Mock response');
    expect(result.finishReason).toBe('stop');
  });

  it('returns signal facet JSON when prompt contains ids', async () => {
    const provider = createMockProvider();
    const result = await provider.complete({
      requestId: 'req_test',
      prompt: 'id: 123\nid: 456',
      responseFormat: 'json',
      timeoutMs: 1000,
    });
    const parsed = JSON.parse(result.text);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].signal_id).toBe(123);
    expect(parsed[1].signal_id).toBe(456);
  });
});
