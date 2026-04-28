import { z } from 'zod';

export const CompleteRequestSchema = z.object({
  system: z.string().optional(),
  prompt: z.string().min(1),
  model: z.string().optional(),
  provider: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  maxCompletionTokens: z.number().int().positive().optional(),
  responseFormat: z.enum(['text', 'json']).default('text'),
  timeoutMs: z.number().int().positive().optional(),
  retries: z.number().int().min(0).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  extraBody: z.record(z.string(), z.unknown()).optional(),
});

export type CompleteRequest = z.infer<typeof CompleteRequestSchema>;

export type CompleteResponse = {
  text: string;
  finishReason: string;
  provider: string;
  model?: string;
  requestId: string;
  latencyMs: number;
  cachedTokens?: number;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload?: unknown;
};
