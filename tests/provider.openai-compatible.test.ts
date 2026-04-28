import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenAICompatibleProvider } from '../src/providers/openai-compatible.js';

const baseUrl = 'https://api.example.test/v1';

function makeFetchResponse(status: number, body: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('openai-compatible provider', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('rejects when api key is missing', async () => {
    const provider = createOpenAICompatibleProvider({ baseUrl, maxConcurrency: 1 });
    await expect(provider.complete({
      requestId: 'r', prompt: 'hi', responseFormat: 'text', timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });

  it('sends system + prompt as messages and parses content', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeFetchResponse(200, {
      model: 'fake-model',
      choices: [{ message: { content: '  hello world  ' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }));
    globalThis.fetch = fetchMock as any;
    const provider = createOpenAICompatibleProvider({ baseUrl, apiKey: 'test', maxConcurrency: 1 });

    const result = await provider.complete({
      requestId: 'r',
      system: 'You are concise.',
      prompt: 'Say hi',
      model: 'fake-model',
      responseFormat: 'text',
      timeoutMs: 1000,
    });

    expect(result.text).toBe('hello world');
    expect(result.finishReason).toBe('stop');
    expect(result.usage?.totalTokens).toBe(6);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/chat/completions`);
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('fake-model');
    expect(body.messages).toEqual([
      { role: 'system', content: 'You are concise.' },
      { role: 'user', content: 'Say hi' },
    ]);
    expect(init.headers.authorization).toBe('Bearer test');
  });

  it('maps HTTP 429 to PROVIDER_RATE_LIMITED', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeFetchResponse(429, 'rate limit')) as any;
    const provider = createOpenAICompatibleProvider({ baseUrl, apiKey: 'test', maxConcurrency: 1 });
    await expect(provider.complete({
      requestId: 'r', prompt: 'hi', responseFormat: 'text', timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMITED' });
  });

  it('maps non-2xx HTTP responses to PROVIDER_ERROR', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeFetchResponse(500, 'boom')) as any;
    const provider = createOpenAICompatibleProvider({ baseUrl, apiKey: 'test', maxConcurrency: 1 });
    await expect(provider.complete({
      requestId: 'r', prompt: 'hi', responseFormat: 'text', timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('rejects empty content', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeFetchResponse(200, {
      choices: [{ message: { content: '' } }],
    })) as any;
    const provider = createOpenAICompatibleProvider({ baseUrl, apiKey: 'test', maxConcurrency: 1 });
    await expect(provider.complete({
      requestId: 'r', prompt: 'hi', responseFormat: 'text', timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_BAD_RESPONSE' });
  });
});
