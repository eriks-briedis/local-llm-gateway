import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

function intFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

function boolFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (!raw || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

const ConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().positive().max(65535).default(8787),
  provider: z.string().default('mock'),
  defaultModel: z.string().default('gpt-5.1-codex-max'),

  globalMaxConcurrency: z.number().int().positive().default(20),
  globalMaxQueueSize: z.number().int().positive().default(1000),
  defaultProviderMaxConcurrency: z.number().int().positive().default(4),

  mockMaxConcurrency: z.number().int().positive().default(100),
  openaiCompatibleMaxConcurrency: z.number().int().positive().default(10),
  cliSubprocessMaxConcurrency: z.number().int().positive().default(2),
  standaloneCodexMaxConcurrency: z.number().int().positive().default(1),

  requestTimeoutMs: z.number().int().positive().default(300000),
  maxBodySize: z.string().default('4mb'),
  maxOutputChars: z.number().int().positive().default(100000),
  defaultRetries: z.number().int().min(0).default(0),

  authToken: z.string().optional(),
  allowRemoteBind: z.boolean().default(false),
  disableAuthForRemote: z.boolean().default(false),
  logPrompts: z.boolean().default(false),

  openaiBaseUrl: z.string().url().default('https://api.openai.com/v1'),
  openaiApiKey: z.string().optional(),
  openaiOrgId: z.string().optional(),

  cliCommand: z.string().optional(),
  cliArgs: z.array(z.string()).default([]),
  cliWorkdir: z.string().optional(),

  standaloneCodexHome: z.string().optional(),
  standaloneCodexAuthFile: z.string().optional(),
  standaloneCodexBaseUrl: z.string().optional(),
  standaloneCodexTokenUrl: z.string().optional(),
  standaloneCodexClientId: z.string().optional(),
  standaloneCodexRefreshIfExpiring: z.boolean().default(true),
  standaloneCodexRefreshSkewSeconds: z.number().int().nonnegative().optional(),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const config = ConfigSchema.parse({
    host: env.HOST || '127.0.0.1',
    port: intFromEnv(env, 'PORT', 8787),
    provider: env.PROVIDER || 'mock',
    defaultModel: env.DEFAULT_MODEL || 'gpt-5.1-codex-max',

    globalMaxConcurrency: intFromEnv(env, 'GLOBAL_MAX_CONCURRENCY', 20),
    globalMaxQueueSize: intFromEnv(env, 'GLOBAL_MAX_QUEUE_SIZE', 1000),
    defaultProviderMaxConcurrency: intFromEnv(env, 'DEFAULT_PROVIDER_MAX_CONCURRENCY', 4),

    mockMaxConcurrency: intFromEnv(env, 'MOCK_MAX_CONCURRENCY', 100),
    openaiCompatibleMaxConcurrency: intFromEnv(env, 'OPENAI_COMPATIBLE_MAX_CONCURRENCY', 10),
    cliSubprocessMaxConcurrency: intFromEnv(env, 'CLI_SUBPROCESS_MAX_CONCURRENCY', 2),
    standaloneCodexMaxConcurrency: intFromEnv(env, 'STANDALONE_CODEX_MAX_CONCURRENCY', 1),

    requestTimeoutMs: intFromEnv(env, 'REQUEST_TIMEOUT_MS', 300000),
    maxBodySize: env.MAX_BODY_SIZE || '4mb',
    maxOutputChars: intFromEnv(env, 'MAX_OUTPUT_CHARS', 100000),
    defaultRetries: intFromEnv(env, 'DEFAULT_RETRIES', 0),

    authToken: env.AUTH_TOKEN || undefined,
    allowRemoteBind: boolFromEnv(env, 'ALLOW_REMOTE_BIND', false),
    disableAuthForRemote: boolFromEnv(env, 'DISABLE_AUTH_FOR_REMOTE', false),
    logPrompts: boolFromEnv(env, 'LOG_PROMPTS', false),

    openaiBaseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    openaiApiKey: env.OPENAI_API_KEY || undefined,
    openaiOrgId: env.OPENAI_ORG_ID || undefined,

    cliCommand: env.CLI_COMMAND || undefined,
    cliArgs: env.CLI_ARGS ? env.CLI_ARGS.split(',').map(s => s.trim()).filter(Boolean) : [],
    cliWorkdir: env.CLI_WORKDIR || undefined,

    standaloneCodexHome: env.STANDALONE_CODEX_HOME || undefined,
    standaloneCodexAuthFile: env.STANDALONE_CODEX_AUTH_FILE || undefined,
    standaloneCodexBaseUrl: env.STANDALONE_CODEX_BASE_URL || undefined,
    standaloneCodexTokenUrl: env.STANDALONE_CODEX_TOKEN_URL || undefined,
    standaloneCodexClientId: env.STANDALONE_CODEX_CLIENT_ID || undefined,
    standaloneCodexRefreshIfExpiring: boolFromEnv(env, 'STANDALONE_CODEX_REFRESH_IF_EXPIRING', true),
    standaloneCodexRefreshSkewSeconds: env.STANDALONE_CODEX_REFRESH_SKEW_SECONDS
      ? intFromEnv(env, 'STANDALONE_CODEX_REFRESH_SKEW_SECONDS', 0)
      : undefined,
  });

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.allowRemoteBind) {
    throw new Error('Remote bind requires ALLOW_REMOTE_BIND=1');
  }

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.authToken && !config.disableAuthForRemote) {
    throw new Error('Remote bind requires AUTH_TOKEN unless DISABLE_AUTH_FOR_REMOTE=1');
  }

  return config;
}
