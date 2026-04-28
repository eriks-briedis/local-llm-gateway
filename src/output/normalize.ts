import type { CompleteResponse } from '../api/schemas.js';
import type { ProviderResponse } from '../providers/Provider.js';
import { assertValidJsonText } from './json.js';

export function normalizeProviderResponse(args: {
  providerName: string;
  requestId: string;
  startedAt: number;
  responseFormat: 'text' | 'json';
  response: ProviderResponse;
}): CompleteResponse {
  const text = args.responseFormat === 'json'
    ? assertValidJsonText(args.response.text)
    : args.response.text.trim();

  return {
    text,
    finishReason: args.response.finishReason || 'stop',
    provider: args.providerName,
    model: args.response.model,
    requestId: args.requestId,
    latencyMs: Date.now() - args.startedAt,
    cachedTokens: args.response.cachedTokens,
    usage: args.response.usage,
    payload: args.response.payload,
  };
}
