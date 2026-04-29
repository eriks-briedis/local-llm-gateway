import type { FetchLike, StandaloneCodexCredentials } from './codex-auth.js';

export class CodexClientError extends Error {
  readonly status: number;
  readonly body?: unknown;

  constructor(message: string, options: { status: number; body?: unknown }) {
    super(message);
    this.name = 'CodexClientError';
    this.status = options.status;
    this.body = options.body;
  }
}

export type CompleteWithStandaloneCodexOptions = {
  credentials: StandaloneCodexCredentials;
  model: string;
  instructions: string;
  inputText: string;
  sessionId?: string;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  extraBody?: Record<string, unknown>;
};

export type CodexCompletionResult = {
  text: string;
  finishReason: string;
  model?: string;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload: unknown;
};

function extractText(payload: any): string {
  const output_text = payload?.output_text;
  if (typeof output_text === 'string' && output_text) return output_text;
  const items = Array.isArray(payload?.output) ? payload.output : [];
  const parts: string[] = [];
  for (const item of items) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const block of content) {
      if (typeof block?.text === 'string') parts.push(block.text);
    }
  }
  return parts.join('');
}

type SseEvent = { event: string | null; data: string };

function parseSseStream(raw: string): SseEvent[] {
  const events: SseEvent[] = [];
  const blocks = raw.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event: string | null = null;
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      let value = idx === -1 ? '' : line.slice(idx + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') dataLines.push(value);
    }
    if (dataLines.length) events.push({ event, data: dataLines.join('\n') });
  }
  return events;
}

function aggregateStream(raw: string): { payload: any; deltaText: string } {
  let payload: any = null;
  const deltas: string[] = [];
  for (const evt of parseSseStream(raw)) {
    if (evt.data === '[DONE]') continue;
    let parsed: any;
    try { parsed = JSON.parse(evt.data); } catch { continue; }
    const type = evt.event ?? parsed?.type;
    if (type === 'response.output_text.delta' && typeof parsed?.delta === 'string') {
      deltas.push(parsed.delta);
    } else if (type === 'response.completed' && parsed?.response) {
      payload = parsed.response;
    } else if (type === 'response.failed' || type === 'error') {
      const err = parsed?.response?.error ?? parsed?.error ?? parsed;
      throw new CodexClientError(
        `Codex Responses stream returned ${type}: ${typeof err?.message === 'string' ? err.message : JSON.stringify(err)}`,
        { status: 502, body: parsed },
      );
    }
  }
  return { payload, deltaText: deltas.join('') };
}

export async function completeWithStandaloneCodex(
  options: CompleteWithStandaloneCodexOptions,
): Promise<CodexCompletionResult> {
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as FetchLike);
  if (!fetchFn) {
    throw new CodexClientError('No fetch implementation available for Codex client.', { status: 0 });
  }
  const baseUrl = options.credentials.base_url.replace(/\/$/, '');

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: `Bearer ${options.credentials.api_key}`,
  };
  if (options.sessionId) {
    headers.session_id = options.sessionId;
    headers['x-client-request-id'] = options.sessionId;
  }

  const body: Record<string, unknown> = {
    model: options.model,
    instructions: options.instructions,
    input: [{ role: 'user', content: [{ type: 'input_text', text: options.inputText }] }],
    store: false,
    stream: true,
    ...(options.extraBody ?? {}),
  };
  if (options.sessionId) body.prompt_cache_key = options.sessionId;

  const controller = options.timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null;

  try {
    const res = await fetchFn(`${baseUrl}/responses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller?.signal,
    });

    const text = await res.text();

    if (!res.ok) {
      let errBody: unknown = text;
      try { errBody = text ? JSON.parse(text) : text; } catch { /* keep text */ }
      throw new CodexClientError(
        `Codex Responses request failed (HTTP ${res.status}).`,
        { status: res.status, body: errBody },
      );
    }

    const contentType = res.headers?.get?.('content-type') ?? '';
    const isSse = contentType.includes('text/event-stream') || /^\s*(event:|data:)/m.test(text);

    let payload: any = null;
    let completionText = '';
    if (isSse) {
      const aggregated = aggregateStream(text);
      payload = aggregated.payload;
      completionText = extractText(payload) || aggregated.deltaText;
    } else {
      try { payload = text ? JSON.parse(text) : null; } catch { /* ignore */ }
      completionText = extractText(payload);
    }

    const usage = payload?.usage ?? null;

    return {
      text: completionText,
      finishReason: typeof payload?.status === 'string' ? payload.status : 'completed',
      model: typeof payload?.model === 'string' ? payload.model : options.model,
      usage: usage
        ? {
            inputTokens: usage.input_tokens ?? null,
            outputTokens: usage.output_tokens ?? null,
            totalTokens: usage.total_tokens ?? null,
          }
        : undefined,
      payload,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
