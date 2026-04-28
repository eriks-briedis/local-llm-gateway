import type { FastifyRequest } from 'fastify';
import { GatewayError } from './errors.js';

export function assertAuthorized(req: FastifyRequest, authToken?: string): void {
  if (!authToken) return;
  const header = req.headers.authorization;
  if (!header || header !== `Bearer ${authToken}`) {
    throw new GatewayError('UNAUTHORIZED', 'Missing or invalid bearer token', 401);
  }
}
