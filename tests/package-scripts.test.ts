import fsp from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('package scripts', () => {
  it('provides a short npm command for standalone Codex login', async () => {
    const pkg = JSON.parse(await fsp.readFile('package.json', 'utf8'));

    expect(pkg.scripts['auth:codex']).toBe('tsx src/index.ts auth:codex');
    expect(pkg.scripts['auth:codex:status']).toBe('tsx src/index.ts auth:codex:status');
  });
});
