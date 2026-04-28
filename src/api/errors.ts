export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'QUEUE_FULL'
  | 'REQUEST_TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_BAD_RESPONSE'
  | 'JSON_PARSE_FAILED'
  | 'OUTPUT_TOO_LARGE'
  | 'INTERNAL_ERROR';

export class GatewayError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public statusCode = 500,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function errorBody(err: GatewayError, requestId?: string) {
  return {
    error: {
      code: err.code,
      message: err.message,
      requestId,
      details: err.details,
    },
  };
}
