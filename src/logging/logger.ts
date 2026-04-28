import { redactSecrets } from './redact.js';

export type LogLevel = 'info' | 'warn' | 'error';

export type Logger = {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
};

export function createLogger(opts: { logPrompts: boolean }): Logger {
  function emit(level: LogLevel, event: string, fields?: Record<string, unknown>): void {
    const safe = fields ? (redactSecrets(fields) as Record<string, unknown>) : undefined;
    if (safe && !opts.logPrompts) {
      delete safe.prompt;
      delete safe.system;
    }
    const line = {
      ts: new Date().toISOString(),
      level,
      event,
      ...(safe || {}),
    };
    const stream = level === 'error' ? process.stderr : process.stdout;
    stream.write(JSON.stringify(line) + '\n');
  }
  return {
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
  };
}

export const noopLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};
