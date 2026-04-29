#!/usr/bin/env node
import { loadConfig } from './config.js';
import { buildServer } from './server.js';
import { createProviders } from './providers/registry.js';
import { ProviderScheduler } from './queue/ProviderScheduler.js';
import { createLogger } from './logging/logger.js';
import {
  getStandaloneCodexAuthStatus,
  loginStandaloneCodex,
  resolveCodexAuthPaths,
} from './auth/codex-auth.js';

async function main() {
  const command = process.argv[2] || 'start';
  const config = loadConfig();
  const codexAuthPaths = () => resolveCodexAuthPaths({
    appName: 'local-llm-gateway',
    homeEnvVar: 'STANDALONE_CODEX_HOME',
    authFile: config.standaloneCodexAuthFile,
  });

  if (command === 'auth:codex') {
    const paths = codexAuthPaths();
    const creds = await loginStandaloneCodex({
      paths,
      baseUrl: config.standaloneCodexBaseUrl,
      tokenUrl: config.standaloneCodexTokenUrl,
      clientId: config.standaloneCodexClientId,
      printFn: (msg) => process.stdout.write(`${msg}\n`),
    });
    console.log(`Saved standalone Codex auth to ${paths.authFile}`);
    console.log(`Provider: ${creds.provider}`);
    console.log(`Base URL: ${creds.base_url}`);
    return;
  }

  if (command === 'auth:codex:status') {
    const status = await getStandaloneCodexAuthStatus(codexAuthPaths());
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  const providers = createProviders(config);
  const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
  const logger = createLogger({ logPrompts: config.logPrompts });

  if (command === 'start') {
    const app = buildServer({ config, providers, scheduler, startedAt: new Date(), logger });
    await app.listen({ host: config.host, port: config.port });
    logger.info('server.listening', {
      host: config.host,
      port: config.port,
      provider: config.provider,
    });
    return;
  }

  if (command === 'complete') {
    const promptIndex = process.argv.indexOf('--prompt');
    const providerIndex = process.argv.indexOf('--provider');
    const prompt = promptIndex >= 0 ? process.argv[promptIndex + 1] : undefined;
    const providerName = providerIndex >= 0 ? process.argv[providerIndex + 1] : config.provider;
    if (!prompt) throw new Error('Usage: local-llm-gateway complete --prompt "..." [--provider mock]');
    const result = await scheduler.execute(providerName, {
      requestId: 'cli',
      prompt,
      responseFormat: 'text',
      timeoutMs: config.requestTimeoutMs,
      model: config.defaultModel,
    });
    console.log(result.text);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
