import type { AppConfig } from '../config.js';
import { GatewayError } from '../api/errors.js';
import type { Provider } from './Provider.js';
import { createMockProvider } from './mock.js';
import { createOpenAICompatibleProvider } from './openai-compatible.js';
import { createCliSubprocessProvider } from './cli-subprocess.js';
import { createStandaloneCodexProvider } from './standalone-codex.js';

export function createProviders(config: AppConfig): Map<string, Provider> {
  const providers = new Map<string, Provider>();
  providers.set('mock', createMockProvider(config.mockMaxConcurrency));
  providers.set('openai-compatible', createOpenAICompatibleProvider({
    baseUrl: config.openaiBaseUrl,
    apiKey: config.openaiApiKey,
    orgId: config.openaiOrgId,
    maxConcurrency: config.openaiCompatibleMaxConcurrency,
  }));
  providers.set('cli-subprocess', createCliSubprocessProvider({
    command: config.cliCommand,
    cliArgs: config.cliArgs,
    workdir: config.cliWorkdir,
    maxConcurrency: config.cliSubprocessMaxConcurrency,
    maxOutputChars: config.maxOutputChars,
  }));
  providers.set('standalone-codex', createStandaloneCodexProvider({
    home: config.standaloneCodexHome,
    authFile: config.standaloneCodexAuthFile,
    baseUrl: config.standaloneCodexBaseUrl,
    tokenUrl: config.standaloneCodexTokenUrl,
    clientId: config.standaloneCodexClientId,
    maxConcurrency: config.standaloneCodexMaxConcurrency,
    refreshIfExpiring: config.standaloneCodexRefreshIfExpiring,
    refreshSkewSeconds: config.standaloneCodexRefreshSkewSeconds,
  }));
  return providers;
}

export function getProvider(providers: Map<string, Provider>, name: string): Provider {
  const provider = providers.get(name);
  if (!provider) {
    throw new GatewayError(
      'PROVIDER_UNAVAILABLE',
      `Unknown provider '${name}'. Available providers: ${[...providers.keys()].join(', ')}`,
      400,
    );
  }
  return provider;
}
