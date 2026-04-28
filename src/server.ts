import Fastify from 'fastify';
import type { AppConfig } from './config.js';
import { registerRoutes } from './api/routes.js';
import type { Provider } from './providers/Provider.js';
import { ProviderScheduler } from './queue/ProviderScheduler.js';
import type { Logger } from './logging/logger.js';

export function buildServer(args: {
  config: AppConfig;
  providers: Map<string, Provider>;
  scheduler: ProviderScheduler;
  startedAt: Date;
  logger?: Logger;
}) {
  const app = Fastify({
    logger: false,
    bodyLimit: parseBodyLimit(args.config.maxBodySize),
  });

  registerRoutes(app, args);
  return app;
}

function parseBodyLimit(value: string): number {
  const match = value.match(/^(\d+)(kb|mb)?$/i);
  if (!match) return 4 * 1024 * 1024;
  const n = Number(match[1]);
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'kb') return n * 1024;
  if (unit === 'mb') return n * 1024 * 1024;
  return n;
}
