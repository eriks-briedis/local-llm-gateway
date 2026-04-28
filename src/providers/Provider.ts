export type ProviderConcurrencyMode =
  | 'stateless-http'
  | 'fresh-process-per-request'
  | 'persistent-worker-pool'
  | 'single-flight';

export type ProviderRequest = {
  requestId: string;
  system?: string;
  prompt: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  maxCompletionTokens?: number;
  responseFormat: 'text' | 'json';
  timeoutMs: number;
  metadata?: Record<string, unknown>;
  extraBody?: Record<string, unknown>;
};

export type ProviderResponse = {
  text: string;
  finishReason: string;
  model?: string;
  cachedTokens?: number;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload?: unknown;
};

export interface Provider {
  name: string;
  mode: ProviderConcurrencyMode;
  maxConcurrency: number;
  health(): Promise<{ ok: boolean; detail?: string }>;
  complete(request: ProviderRequest): Promise<ProviderResponse>;
}
