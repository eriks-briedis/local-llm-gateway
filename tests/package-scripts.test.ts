import fsp from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('package scripts', () => {
  it('provides a short npm command for standalone Codex login', async () => {
    const pkg = JSON.parse(await fsp.readFile('package.json', 'utf8'));

    expect(pkg.scripts['auth:codex']).toBe('tsx src/index.ts auth:codex');
    expect(pkg.scripts['auth:codex:status']).toBe('tsx src/index.ts auth:codex:status');
  });

  it('provides an npm command that starts the built gateway in the background', async () => {
    const pkg = JSON.parse(await fsp.readFile('package.json', 'utf8'));

    expect(pkg.scripts['start:bg']).toContain('nohup node dist/index.js start');
    expect(pkg.scripts['start:bg']).toContain('.run/local-llm-gateway.pid');
    expect(pkg.scripts['start:bg']).toContain('.run/local-llm-gateway.log');
    expect(pkg.scripts['start:background']).toBe('npm run start:bg');
  });
});
