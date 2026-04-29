import { GatewayError } from '../api/errors.js';
import {
  CodexAuthError,
  CodexStandaloneAuthStore,
  resolveCodexAuthPaths,
  resolveStandaloneCodexCredentials,
  type FetchLike,
} from '../auth/codex-auth.js';
import { CodexClientError, completeWithStandaloneCodex } from '../auth/codex-client.js';
import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export type StandaloneCodexProviderOptions = {
  appName?: string;
  home?: string;
  homeEnvVar?: string;
  authFile?: string;
  baseUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  maxConcurrency?: number;
  refreshIfExpiring?: boolean;
  refreshSkewSeconds?: number;
  fetchFn?: FetchLike;
  env?: NodeJS.ProcessEnv;
};

function buildExtraBody(request: ProviderRequest): Record<string, unknown> {
  const extraBody: Record<string, unknown> = { ...(request.extraBody ?? {}) };

  if (request.responseFormat === 'json' && !('text' in extraBody)) {
    extraBody.text = { format: { type: 'json_object' } };
  }
  if (typeof request.maxCompletionTokens === 'number' && !('max_output_tokens' in extraBody)) {
    extraBody.max_output_tokens = request.maxCompletionTokens;
  } else if (typeof request.maxTokens === 'number' && !('max_output_tokens' in extraBody)) {
    extraBody.max_output_tokens = request.maxTokens;
  }
  if (typeof request.temperature === 'number' && !('temperature' in extraBody)) {
    extraBody.temperature = request.temperature;
  }

  return extraBody;
}

function mapAuthError(err: CodexAuthError): GatewayError {
  return new GatewayError(
    'PROVIDER_UNAVAILABLE',
    `${err.message} Configure standalone Codex auth before using provider 'standalone-codex'.`,
    503,
    { code: err.code, reloginRequired: err.reloginRequired },
  );
}

function mapClientError(err: CodexClientError): GatewayError {
  if (err.status === 429) {
    return new GatewayError('PROVIDER_RATE_LIMITED', err.message, 429, err.body);
  }
  if (err.status >= 500) {
    return new GatewayError('PROVIDER_ERROR', err.message, 502, err.body);
  }
  return new GatewayError('PROVIDER_ERROR', err.message, err.status || 500, err.body);
}

export function createStandaloneCodexProvider(options: StandaloneCodexProviderOptions = {}): Provider {
  const maxConcurrency = options.maxConcurrency ?? 1;
  const env = options.home
    ? { ...(options.env ?? process.env), [options.homeEnvVar ?? 'STANDALONE_CODEX_HOME']: options.home }
    : options.env;
  const paths = resolveCodexAuthPaths({
    appName: options.appName ?? 'local-llm-gateway',
    homeEnvVar: options.homeEnvVar ?? 'STANDALONE_CODEX_HOME',
    authFile: options.authFile,
    env,
  });
  const store = new CodexStandaloneAuthStore(paths);

  return {
    name: 'standalone-codex',
    mode: 'stateless-http',
    maxConcurrency,
    async health() {
      try {
        await store.readTokens();
        return { ok: true, detail: `standalone Codex auth configured at ${paths.authFile}` };
      } catch (err) {
        if (err instanceof CodexAuthError) {
          return { ok: false, detail: err.message };
        }
        throw err;
      }
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      try {
        const credentials = await resolveStandaloneCodexCredentials(store, {
          baseUrl: options.baseUrl,
          tokenUrl: options.tokenUrl,
          clientId: options.clientId,
          fetchFn: options.fetchFn,
          refreshIfExpiring: options.refreshIfExpiring,
          refreshSkewSeconds: options.refreshSkewSeconds,
        });

        const result = await completeWithStandaloneCodex({
          credentials,
          model: request.model ?? 'gpt-5.1-codex-max',
          instructions: request.system ?? '',
          inputText: request.prompt,
          sessionId: request.requestId,
          timeoutMs: request.timeoutMs,
          fetchFn: options.fetchFn,
          extraBody: buildExtraBody(request),
        });

        const text = result.text.trim();
        if (!text) {
          throw new GatewayError('PROVIDER_BAD_RESPONSE', 'Codex provider returned empty text', 502, result.payload);
        }

        return {
          text,
          finishReason: result.finishReason,
          model: result.model,
          usage: result.usage,
          payload: result.payload,
        };
      } catch (err) {
        if (err instanceof GatewayError) throw err;
        if (err instanceof CodexAuthError) throw mapAuthError(err);
        if (err instanceof CodexClientError) throw mapClientError(err);
        throw err;
      }
    },
  };
}
