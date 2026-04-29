import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStandaloneCodexProvider } from '../src/providers/standalone-codex.js';

function makeFetchResponse(status: number, body: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

async function writeAuthFile(dir: string, tokens = { access_token: 'at', refresh_token: 'rt' }) {
  const authFile = path.join(dir, 'codex-auth.json');
  await fsp.writeFile(authFile, JSON.stringify({
    version: 1,
    auth_mode: 'chatgpt',
    tokens,
    last_refresh: '2026-04-29T00:00:00Z',
  }));
  return authFile;
}

describe('standalone-codex provider', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'standalone-codex-provider-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('loads standalone Codex credentials and completes through the Responses API', async () => {
    const authFile = await writeAuthFile(tmpDir);
    const fetchMock = vi.fn().mockResolvedValue(makeFetchResponse(200, {
      output_text: '  Codex provider response  ',
      status: 'completed',
      model: 'gpt-5.1-codex-max',
      usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
    }));

    const provider = createStandaloneCodexProvider({
      authFile,
      baseUrl: 'https://codex.example.test/api',
      maxConcurrency: 2,
      fetchFn: fetchMock,
    });

    const result = await provider.complete({
      requestId: 'req-123',
      system: 'You are concise.',
      prompt: 'Say hi',
      model: 'gpt-5.1-codex-max',
      responseFormat: 'json',
      timeoutMs: 1000,
      maxCompletionTokens: 200,
      temperature: 0.2,
      extraBody: { reasoning: { effort: 'low' } },
    });

    expect(result.text).toBe('Codex provider response');
    expect(result.finishReason).toBe('completed');
    expect(result.model).toBe('gpt-5.1-codex-max');
    expect(result.usage?.totalTokens).toBe(10);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://codex.example.test/api/responses');
    expect(init.headers.authorization).toBe('Bearer at');
    expect(init.headers.session_id).toBe('req-123');

    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gpt-5.1-codex-max');
    expect(body.instructions).toBe('You are concise.');
    expect(body.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'Say hi' }] }]);
    expect(body.text).toEqual({ format: { type: 'json_object' } });
    expect(body.max_output_tokens).toBe(200);
    expect(body.temperature).toBe(0.2);
    expect(body.reasoning).toEqual({ effort: 'low' });
  });

  it('reports missing standalone auth as provider unavailable', async () => {
    const provider = createStandaloneCodexProvider({
      authFile: path.join(tmpDir, 'missing.json'),
      maxConcurrency: 1,
      fetchFn: vi.fn(),
    });

    await expect(provider.complete({
      requestId: 'req-missing',
      prompt: 'hi',
      responseFormat: 'text',
      timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', statusCode: 503 });
  });

  it('maps Codex HTTP rate limits to provider rate limits', async () => {
    const authFile = await writeAuthFile(tmpDir);
    const provider = createStandaloneCodexProvider({
      authFile,
      maxConcurrency: 1,
      fetchFn: vi.fn().mockResolvedValue(makeFetchResponse(429, { error: 'rate_limit' })),
    });

    await expect(provider.complete({
      requestId: 'req-rate',
      prompt: 'hi',
      responseFormat: 'text',
      timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMITED', statusCode: 429 });
  });
});
