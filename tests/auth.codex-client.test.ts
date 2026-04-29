import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { completeWithStandaloneCodex } from '../src/auth/codex-client.js';

const baseUrl = 'https://chatgpt.com/backend-api/codex';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('completeWithStandaloneCodex', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('posts to /responses with bearer auth, instructions, input and store=false', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {
      output_text: 'hello',
      status: 'completed',
      usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
      model: 'gpt-5-codex',
    }));
    globalThis.fetch = fetchMock as any;

    const result = await completeWithStandaloneCodex({
      credentials: { provider: 'openai-codex', base_url: baseUrl, api_key: 'at',
        source: 'standalone-codex-auth-store', last_refresh: null, auth_mode: 'chatgpt' },
      model: 'gpt-5-codex',
      instructions: 'You are concise.',
      inputText: 'Say hello',
      sessionId: 'sess-1',
    });

    expect(result.text).toBe('hello');
    expect(result.finishReason).toBe('completed');
    expect(result.usage?.totalTokens).toBe(6);
    expect(result.model).toBe('gpt-5-codex');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/responses`);
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe('Bearer at');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers.session_id).toBe('sess-1');
    expect(init.headers['x-client-request-id']).toBe('sess-1');

    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gpt-5-codex');
    expect(body.instructions).toBe('You are concise.');
    expect(body.store).toBe(false);
    expect(body.prompt_cache_key).toBe('sess-1');
    expect(body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: 'Say hello' }] },
    ]);
  });

  it('omits session-related fields when sessionId is not provided', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { output_text: 'ok', status: 'completed' }));
    globalThis.fetch = fetchMock as any;

    await completeWithStandaloneCodex({
      credentials: { provider: 'openai-codex', base_url: baseUrl, api_key: 'at',
        source: 'standalone-codex-auth-store', last_refresh: null, auth_mode: 'chatgpt' },
      model: 'gpt-5-codex',
      instructions: '',
      inputText: 'hi',
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.session_id).toBeUndefined();
    expect(init.headers['x-client-request-id']).toBeUndefined();
    const body = JSON.parse(init.body as string);
    expect(body.prompt_cache_key).toBeUndefined();
  });

  it('reads text from output[].content[].text when output_text is missing', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(200, {
      output: [{ content: [{ type: 'output_text', text: 'piece-a' }, { type: 'output_text', text: 'piece-b' }] }],
      status: 'completed',
    })) as any;

    const result = await completeWithStandaloneCodex({
      credentials: { provider: 'openai-codex', base_url: baseUrl, api_key: 'at',
        source: 'standalone-codex-auth-store', last_refresh: null, auth_mode: 'chatgpt' },
      model: 'gpt-5-codex',
      instructions: '',
      inputText: 'hi',
    });
    expect(result.text).toBe('piece-apiece-b');
  });

  it('maps non-2xx HTTP responses to errors with status code', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(401, { error: 'invalid_token' })) as any;
    await expect(
      completeWithStandaloneCodex({
        credentials: { provider: 'openai-codex', base_url: baseUrl, api_key: 'at',
          source: 'standalone-codex-auth-store', last_refresh: null, auth_mode: 'chatgpt' },
        model: 'gpt-5-codex',
        instructions: '',
        inputText: 'hi',
      }),
    ).rejects.toMatchObject({ status: 401 });
  });
});
