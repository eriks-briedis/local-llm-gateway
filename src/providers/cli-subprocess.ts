import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GatewayError } from '../api/errors.js';
import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export function createCliSubprocessProvider(args: {
  command?: string;
  cliArgs: string[];
  workdir?: string;
  maxConcurrency: number;
  maxOutputChars: number;
}): Provider {
  return {
    name: 'cli-subprocess',
    mode: 'fresh-process-per-request',
    maxConcurrency: args.maxConcurrency,
    async health() {
      return { ok: Boolean(args.command), detail: args.command || 'CLI_COMMAND not configured' };
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      if (!args.command) {
        throw new GatewayError('PROVIDER_UNAVAILABLE', 'CLI_COMMAND is not configured', 503);
      }

      const tempDir = args.workdir
        ? null
        : await mkdtemp(join(tmpdir(), 'local-llm-gateway-'));
      const cwd = args.workdir || tempDir!;

      try {
        return await runOnce({
          command: args.command,
          cliArgs: args.cliArgs,
          cwd,
          maxOutputChars: args.maxOutputChars,
          request,
        });
      } finally {
        if (tempDir) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    },
  };
}

function runOnce(opts: {
  command: string;
  cliArgs: string[];
  cwd: string;
  maxOutputChars: number;
  request: ProviderRequest;
}): Promise<ProviderResponse> {
  const { command, cliArgs, cwd, maxOutputChars, request } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(command, cliArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    let outputTooLarge = false;
    let killedForTimeout = false;
    let settled = false;

    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const settleResolve = (value: ProviderResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      killedForTimeout = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, request.timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > maxOutputChars) {
        outputTooLarge = true;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    });

    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      settleReject(new GatewayError('PROVIDER_ERROR', `Failed to spawn CLI: ${err.message}`, 502));
    });

    child.on('close', (code) => {
      if (killedForTimeout) {
        return settleReject(new GatewayError('REQUEST_TIMEOUT', `CLI timed out after ${request.timeoutMs}ms`, 504));
      }
      if (outputTooLarge) {
        return settleReject(new GatewayError('OUTPUT_TOO_LARGE', `CLI output exceeded ${maxOutputChars} characters`, 502));
      }
      if (code !== 0) {
        return settleReject(new GatewayError(
          'PROVIDER_ERROR',
          `CLI exited with code ${code}: ${stderr.trim().slice(0, 500) || '<no stderr>'}`,
          502,
        ));
      }
      const text = stdout.trim();
      if (!text) {
        return settleReject(new GatewayError('PROVIDER_BAD_RESPONSE', 'CLI produced no output', 502));
      }
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch { /* may be plain text */ }

      if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
        return settleResolve({
          text: parsed.text,
          finishReason: typeof parsed.finishReason === 'string' ? parsed.finishReason : 'stop',
          model: typeof parsed.model === 'string' ? parsed.model : request.model,
          cachedTokens: typeof parsed.cachedTokens === 'number' ? parsed.cachedTokens : 0,
          usage: parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : { inputTokens: null, outputTokens: null, totalTokens: null },
          payload: parsed.payload,
        });
      }

      settleResolve({
        text,
        finishReason: 'stop',
        model: request.model,
        cachedTokens: 0,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      });
    });

    const stdinPayload = JSON.stringify({
      requestId: request.requestId,
      system: request.system,
      prompt: request.prompt,
      model: request.model,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      maxCompletionTokens: request.maxCompletionTokens,
      responseFormat: request.responseFormat,
      timeoutMs: request.timeoutMs,
      metadata: request.metadata,
    });
    child.stdin.end(stdinPayload);
  });
}
