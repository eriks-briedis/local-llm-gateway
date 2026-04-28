import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { ZodError } from 'zod';
import type { AppConfig } from '../config.js';
import { errorBody, GatewayError } from './errors.js';
import { CompleteRequestSchema } from './schemas.js';
import type { Provider } from '../providers/Provider.js';
import type { ProviderScheduler } from '../queue/ProviderScheduler.js';
import { normalizeProviderResponse } from '../output/normalize.js';
import { assertAuthorized } from './auth.js';
import { aggregateGlobal } from '../metrics/metrics.js';
import { noopLogger, type Logger } from '../logging/logger.js';

export function registerRoutes(app: FastifyInstance, args: {
  config: AppConfig;
  providers: Map<string, Provider>;
  scheduler: ProviderScheduler;
  startedAt: Date;
  logger?: Logger;
}) {
  const logger = args.logger ?? noopLogger;

  app.get('/health', async () => ({
    ok: true,
    service: 'local-llm-gateway',
    version: '0.1.0',
    provider: args.config.provider,
    uptimeSec: Math.floor((Date.now() - args.startedAt.getTime()) / 1000),
  }));

  app.get('/status', async () => {
    const providers = args.scheduler.stats();
    return {
      ok: true,
      startedAt: args.startedAt.toISOString(),
      global: aggregateGlobal(providers),
      providers,
    };
  });

  app.post('/complete', async (req, reply) => {
    const requestId = nanoid();
    const startedAt = Date.now();
    let providerName = args.config.provider;
    try {
      assertAuthorized(req, args.config.authToken);
      const parsed = CompleteRequestSchema.parse(req.body);
      providerName = parsed.provider || args.config.provider;
      logger.info('complete.start', {
        requestId,
        provider: providerName,
        model: parsed.model || args.config.defaultModel,
        responseFormat: parsed.responseFormat,
        promptChars: parsed.prompt.length,
        prompt: parsed.prompt,
        system: parsed.system,
      });
      const providerResponse = await args.scheduler.execute(providerName, {
        requestId,
        system: parsed.system,
        prompt: parsed.prompt,
        model: parsed.model || args.config.defaultModel,
        temperature: parsed.temperature,
        maxTokens: parsed.maxTokens,
        maxCompletionTokens: parsed.maxCompletionTokens,
        responseFormat: parsed.responseFormat,
        timeoutMs: parsed.timeoutMs || args.config.requestTimeoutMs,
        metadata: parsed.metadata,
        extraBody: parsed.extraBody,
      });
      const normalized = normalizeProviderResponse({
        providerName,
        requestId,
        startedAt,
        responseFormat: parsed.responseFormat,
        response: providerResponse,
      });
      logger.info('complete.end', {
        requestId,
        provider: providerName,
        model: normalized.model,
        finishReason: normalized.finishReason,
        latencyMs: normalized.latencyMs,
      });
      return normalized;
    } catch (err) {
      if (err instanceof ZodError) {
        const gatewayErr = new GatewayError('BAD_REQUEST', 'Invalid request body', 400, err.flatten());
        logger.warn('complete.error', {
          requestId,
          provider: providerName,
          code: gatewayErr.code,
          latencyMs: Date.now() - startedAt,
        });
        reply.code(400);
        return errorBody(gatewayErr, requestId);
      }
      if (err instanceof GatewayError) {
        logger.warn('complete.error', {
          requestId,
          provider: providerName,
          code: err.code,
          latencyMs: Date.now() - startedAt,
        });
        reply.code(err.statusCode);
        return errorBody(err, requestId);
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error('complete.error', {
        requestId,
        provider: providerName,
        code: 'INTERNAL_ERROR',
        latencyMs: Date.now() - startedAt,
        message,
      });
      reply.code(500);
      return errorBody(new GatewayError('INTERNAL_ERROR', message), requestId);
    }
  });
}
