import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync, mkdtempSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createCliSubprocessProvider } from '../src/providers/cli-subprocess.js';

const here = dirname(fileURLToPath(import.meta.url));
const fakeCli = join(here, '..', 'examples', 'fake-cli-provider.js');
const nodeBin = process.execPath;

describe('cli-subprocess provider', () => {
  it('returns PROVIDER_UNAVAILABLE when CLI_COMMAND is not configured', async () => {
    const provider = createCliSubprocessProvider({
      cliArgs: [],
      maxConcurrency: 1,
      maxOutputChars: 1000,
    });
    await expect(provider.complete({
      requestId: 'r', prompt: 'hi', responseFormat: 'text', timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });

  it('executes the configured CLI and parses structured output', async () => {
    const provider = createCliSubprocessProvider({
      command: nodeBin,
      cliArgs: [fakeCli],
      maxConcurrency: 1,
      maxOutputChars: 10000,
    });
    const result = await provider.complete({
      requestId: 'r1',
      prompt: 'Say hello',
      responseFormat: 'text',
      timeoutMs: 5000,
      model: 'fake-model',
    });
    expect(result.text).toBe('fake cli response: Say hello');
    expect(result.finishReason).toBe('stop');
    expect(result.model).toBe('fake-model');
  });

  it('times out and returns REQUEST_TIMEOUT when CLI runs too long', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-subprocess-test-'));
    const slowScript = join(dir, 'slow.js');
    writeFileSync(slowScript, [
      "let buf = '';",
      "process.stdin.on('data', c => buf += c);",
      "process.stdin.on('end', () => {",
      "  setTimeout(() => process.stdout.write('late'), 5000);",
      "});",
    ].join('\n'));

    const provider = createCliSubprocessProvider({
      command: nodeBin,
      cliArgs: [slowScript],
      maxConcurrency: 1,
      maxOutputChars: 10000,
    });
    await expect(provider.complete({
      requestId: 'r2', prompt: 'x', responseFormat: 'text', timeoutMs: 200,
    })).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
  });

  it('enforces maxOutputChars and returns OUTPUT_TOO_LARGE', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-subprocess-test-'));
    const noisyScript = join(dir, 'noisy.js');
    writeFileSync(noisyScript, [
      "let buf = '';",
      "process.stdin.on('data', c => buf += c);",
      "process.stdin.on('end', () => {",
      "  const big = 'x'.repeat(2000);",
      "  process.stdout.write(big);",
      "  process.stdout.write(big);",
      "});",
    ].join('\n'));

    const provider = createCliSubprocessProvider({
      command: nodeBin,
      cliArgs: [noisyScript],
      maxConcurrency: 1,
      maxOutputChars: 100,
    });
    await expect(provider.complete({
      requestId: 'r3', prompt: 'x', responseFormat: 'text', timeoutMs: 5000,
    })).rejects.toMatchObject({ code: 'OUTPUT_TOO_LARGE' });
  });

  it('maps non-zero exit code to PROVIDER_ERROR', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-subprocess-test-'));
    const failScript = join(dir, 'fail.js');
    writeFileSync(failScript, [
      "process.stdin.resume();",
      "process.stdin.on('end', () => {",
      "  process.stderr.write('boom');",
      "  process.exit(2);",
      "});",
    ].join('\n'));

    const provider = createCliSubprocessProvider({
      command: nodeBin,
      cliArgs: [failScript],
      maxConcurrency: 1,
      maxOutputChars: 10000,
    });
    await expect(provider.complete({
      requestId: 'r4', prompt: 'x', responseFormat: 'text', timeoutMs: 5000,
    })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  it('returns plain text when CLI emits non-JSON output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-subprocess-test-'));
    const echoScript = join(dir, 'echo.js');
    writeFileSync(echoScript, [
      "let buf = '';",
      "process.stdin.on('data', c => buf += c);",
      "process.stdin.on('end', () => {",
      "  process.stdout.write('hello plain text');",
      "});",
    ].join('\n'));

    const provider = createCliSubprocessProvider({
      command: nodeBin,
      cliArgs: [echoScript],
      maxConcurrency: 1,
      maxOutputChars: 10000,
    });
    const result = await provider.complete({
      requestId: 'r5', prompt: 'x', responseFormat: 'text', timeoutMs: 5000,
    });
    expect(result.text).toBe('hello plain text');
    expect(result.finishReason).toBe('stop');
  });
});
