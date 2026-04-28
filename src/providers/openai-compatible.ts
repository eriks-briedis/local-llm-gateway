import { GatewayError } from '../api/errors.js';
import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export function createOpenAICompatibleProvider(args: {
  baseUrl: string;
  apiKey?: string;
  orgId?: string;
  maxConcurrency: number;
}): Provider {
  return {
    name: 'openai-compatible',
    mode: 'stateless-http',
    maxConcurrency: args.maxConcurrency,
    async health() {
      return { ok: Boolean(args.baseUrl), detail: args.baseUrl };
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      if (!args.apiKey) {
        throw new GatewayError('PROVIDER_UNAVAILABLE', 'OPENAI_API_KEY is required for openai-compatible provider', 503);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), request.timeoutMs);
      try {
        const res = await fetch(`${args.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${args.apiKey}`,
            ...(args.orgId ? { 'openai-organization': args.orgId } : {}),
          },
          body: JSON.stringify({
            model: request.model,
            messages: [
              ...(request.system ? [{ role: 'system', content: request.system }] : []),
              { role: 'user', content: request.prompt },
            ],
            temperature: request.temperature ?? 0,
            max_tokens: request.maxTokens || request.maxCompletionTokens,
            ...(request.extraBody || {}),
          }),
        });

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          if (res.status === 429) {
            throw new GatewayError('PROVIDER_RATE_LIMITED', body || 'Provider rate limited request', 429);
          }
          throw new GatewayError('PROVIDER_ERROR', `Provider returned ${res.status}: ${body || res.statusText}`, 502);
        }

        const payload = await res.json() as any;
        const choice = payload.choices?.[0];
        const text = String(choice?.message?.content || '').trim();
        if (!text) throw new GatewayError('PROVIDER_BAD_RESPONSE', 'Provider returned empty content', 502, payload);
        return {
          text,
          finishReason: choice?.finish_reason || 'stop',
          model: payload.model || request.model,
          cachedTokens: 0,
          usage: {
            inputTokens: payload.usage?.prompt_tokens ?? null,
            outputTokens: payload.usage?.completion_tokens ?? null,
            totalTokens: payload.usage?.total_tokens ?? null,
          },
          payload,
        };
      } catch (err) {
        if (err instanceof GatewayError) throw err;
        if (err instanceof Error && err.name === 'AbortError') {
          throw new GatewayError('REQUEST_TIMEOUT', `Request timed out after ${request.timeoutMs}ms`, 504);
        }
        throw new GatewayError('PROVIDER_ERROR', err instanceof Error ? err.message : String(err), 502);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
