# Local LLM Gateway Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.
>
> **For coding agents:** Start at the first `Status: TODO` task, complete it, update the status to `DONE`, run the verification command, then continue. Do not skip verification. If you stop early, leave unfinished tasks as `TODO` and add a short progress note under the current task.

**Project name:** `local-llm-gateway`

**Goal:** Build a standalone, provider-agnostic local HTTP gateway that lets scripts call LLM providers through a stable `/complete` API with safe local defaults, provider-specific concurrency, queueing, timeouts, structured-output handling, and deterministic mock behavior.

**Architecture:** A TypeScript/Fastify service exposes HTTP endpoints, validates requests with Zod, routes work through a scheduler with global and provider-specific queues, and executes completions through provider adapters. Providers declare their concurrency mode, so stateless HTTP providers can run highly concurrent while CLI/session-backed providers run through bounded isolated worker pools.

**Tech Stack:** Node.js 20+, TypeScript, Fastify, Zod, nanoid, dotenv, Vitest, tsx, undici/fetch, Node `child_process.spawn` for subprocess providers.

---

**Task tracking rules for Claude Code / coding agents:**

- Every implementation task below is headed `### Task N: ...`.
- Every implementation task has an explicit `**Status:** TODO` line.
- Start at the first task whose status is `TODO`.
- Do not skip ahead unless a task is explicitly marked `DONE` or `DEFERRED`.
- After completing a task, run that task's verification command.
- Only change `**Status:** TODO` to `**Status:** DONE` after verification passes.
- If blocked, change status to `BLOCKED` and add a short note with the failed command/output.
- Keep unfinished tasks as `TODO` so the next coding-agent run can resume safely.

### Implementation Progress Checklist

- [x] Task 1: Initialize the standalone TypeScript project
- [x] Task 2: Add configuration loader
- [x] Task 3: Define API schemas and error helpers
- [x] Task 4: Add provider interface and mock provider
- [x] Task 5: Add provider registry
- [x] Task 6: Add provider scheduler with provider-specific concurrency
- [x] Task 7: Add output normalization and JSON helpers
- [x] Task 8: Add auth middleware
- [x] Task 9: Add Fastify server and routes
- [x] Task 10: Return `BAD_REQUEST` for validation failures
- [x] Task 11: Add CLI entrypoint
- [x] Task 12: Add OpenAI-compatible provider
- [x] Task 13: Add CLI subprocess provider
- [x] Task 14: Add status metrics and logging
- [x] Task 15: Add README and integration examples
- [x] Task 16: End-to-end mock verification with `g2-scraper`
- [x] Task 17: Full verification suite
- [x] Task 18: Commit initial implementation

---

## Why the Name Changed

Do **not** call this project `codex-harness-gateway`. The gateway should not be tied to Codex, ChatGPT, Claude, Hermes, OpenAI, Ollama, or any single provider.

Use:

```text
local-llm-gateway
```

Rationale:

- It describes the durable boundary: a local gateway for LLM calls.
- It can support Codex/Hermes later without being branded around either.
- It can route to OpenAI-compatible APIs, local models, CLI tools, mock providers, and future agent harnesses.
- Dependent projects such as `g2-scraper` should only know an HTTP URL and JSON contract.

---

## Core Product Requirements

### Required v1 endpoints

```text
GET  /health
GET  /status
POST /complete
```

### Required v1 providers

```text
mock
openai-compatible
cli-subprocess
```

### Deferred providers

```text
hermes
codex-cli
claude-code
ollama-http
vllm
lmstudio
```

### Required v1 qualities

- Standalone project outside `g2-scraper`.
- Local-only bind by default: `HOST=127.0.0.1`.
- Optional bearer auth.
- Provider-specific concurrency.
- Global concurrency cap.
- Queue size limits.
- Request timeout enforcement.
- Child process timeout/kill for subprocess provider.
- Structured error responses.
- Deterministic mock provider.
- Tests do not require paid tokens.
- No secrets committed or logged.
- Compatible with existing `g2-scraper` `SIGNAL_BACKEND=codex-harness` integration by setting `CODEX_HARNESS_URL=http://127.0.0.1:8787/complete`.

---

## Concurrency Design

Concurrency is a first-class requirement. The gateway must not globally restrict all requests to one-at-a-time because one provider might be unsafe.

### Provider concurrency modes

```ts
export type ProviderConcurrencyMode =
  | 'stateless-http'
  | 'fresh-process-per-request'
  | 'persistent-worker-pool'
  | 'single-flight';
```

Rules:

- `stateless-http`: many concurrent requests up to provider limit.
- `fresh-process-per-request`: each request gets an isolated subprocess and temp workdir.
- `persistent-worker-pool`: each worker handles one request at a time and is reset/recycled.
- `single-flight`: one request at a time only for unsafe providers.

### Default concurrency settings

```bash
GLOBAL_MAX_CONCURRENCY=20
GLOBAL_MAX_QUEUE_SIZE=1000
DEFAULT_PROVIDER_MAX_CONCURRENCY=4

MOCK_MAX_CONCURRENCY=100
OPENAI_COMPATIBLE_MAX_CONCURRENCY=10
CLI_SUBPROCESS_MAX_CONCURRENCY=2
```

### Scheduler shape

```text
HTTP request
  -> validate
  -> assign requestId
  -> select provider
  -> global admission control
  -> provider-specific queue
  -> provider worker lease
  -> provider.complete()
  -> normalize output
  -> HTTP response
```

### Why this matters

- OpenAI-compatible APIs can run many concurrent calls.
- Mock provider can run many concurrent tests.
- CLI-backed providers can still run concurrently through isolated worker processes.
- Unsafe providers can fall back to single-flight without blocking all other providers.

---

## HTTP API Contract

### `GET /health`

Response:

```json
{
  "ok": true,
  "service": "local-llm-gateway",
  "version": "0.1.0",
  "provider": "mock",
  "uptimeSec": 123
}
```

### `GET /status`

Response:

```json
{
  "ok": true,
  "startedAt": "2026-04-28T00:00:00.000Z",
  "global": {
    "running": 2,
    "queued": 5,
    "completed": 120,
    "failed": 3,
    "rejected": 1
  },
  "providers": {
    "mock": {
      "mode": "stateless-http",
      "running": 0,
      "queued": 0,
      "maxConcurrency": 100
    }
  }
}
```

### `POST /complete`

Request:

```ts
export type CompleteRequest = {
  system?: string;
  prompt: string;

  model?: string;
  provider?: string;

  temperature?: number;
  maxTokens?: number;
  maxCompletionTokens?: number;

  responseFormat?: 'text' | 'json';

  timeoutMs?: number;
  retries?: number;

  metadata?: Record<string, unknown>;
  extraBody?: Record<string, unknown>;
};
```

Success response:

```ts
export type CompleteResponse = {
  text: string;
  finishReason: string;
  provider: string;
  model?: string;
  requestId: string;
  latencyMs: number;
  cachedTokens?: number;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload?: unknown;
};
```

Error response:

```ts
export type ErrorResponse = {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
};
```

Standard error codes:

```text
BAD_REQUEST
UNAUTHORIZED
QUEUE_FULL
REQUEST_TIMEOUT
PROVIDER_UNAVAILABLE
PROVIDER_RATE_LIMITED
PROVIDER_ERROR
PROVIDER_BAD_RESPONSE
JSON_PARSE_FAILED
OUTPUT_TOO_LARGE
INTERNAL_ERROR
```

---

## Project Layout

Create this structure:

```text
local-llm-gateway/
  package.json
  tsconfig.json
  README.md
  .env.example
  .gitignore

  src/
    index.ts
    server.ts
    config.ts

    api/
      routes.ts
      schemas.ts
      errors.ts
      auth.ts

    providers/
      Provider.ts
      registry.ts
      mock.ts
      openai-compatible.ts
      cli-subprocess.ts

    queue/
      RequestQueue.ts
      ProviderScheduler.ts

    output/
      normalize.ts
      json.ts

    logging/
      logger.ts
      redact.ts

    metrics/
      metrics.ts

  tests/
    config.test.ts
    api.health.test.ts
    api.complete.test.ts
    api.auth.test.ts
    provider.mock.test.ts
    provider.openai-compatible.test.ts
    provider.cli-subprocess.test.ts
    queue.test.ts
    output.json.test.ts

  examples/
    curl-complete.sh
    fake-cli-provider.js
    g2-scraper.env.example
    node-client.js
```

---

### Task 1: Initialize the standalone TypeScript project

**Status:** DONE

**Objective:** Create a self-contained Node/TypeScript project named `local-llm-gateway`.

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `.env.example`

**Step 1: Create `package.json`**

```json
{
  "name": "local-llm-gateway",
  "version": "0.1.0",
  "description": "Provider-agnostic local HTTP gateway for concurrent LLM completion requests.",
  "type": "module",
  "bin": {
    "local-llm-gateway": "dist/index.js"
  },
  "scripts": {
    "dev": "tsx src/index.ts start",
    "start": "node dist/index.js start",
    "build": "tsc",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "smoke:mock": "tsx src/index.ts complete --provider mock --prompt \"Say hello\""
  },
  "dependencies": {
    "@fastify/cors": "latest",
    "dotenv": "latest",
    "fastify": "latest",
    "nanoid": "latest",
    "zod": "latest"
  },
  "devDependencies": {
    "@types/node": "latest",
    "tsx": "latest",
    "typescript": "latest",
    "vitest": "latest"
  },
  "engines": {
    "node": ">=20"
  }
}
```

**Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "dist"]
}
```

**Step 3: Create `.gitignore`**

```gitignore
node_modules/
dist/
.env
.env.*
!.env.example
coverage/
.tmp/
.DS_Store
```

**Step 4: Create `.env.example`**

```bash
HOST=127.0.0.1
PORT=8787
PROVIDER=mock
DEFAULT_MODEL=gpt-5.1-codex-max

GLOBAL_MAX_CONCURRENCY=20
GLOBAL_MAX_QUEUE_SIZE=1000
DEFAULT_PROVIDER_MAX_CONCURRENCY=4
MOCK_MAX_CONCURRENCY=100
OPENAI_COMPATIBLE_MAX_CONCURRENCY=10
CLI_SUBPROCESS_MAX_CONCURRENCY=2

REQUEST_TIMEOUT_MS=300000
MAX_BODY_SIZE=4mb
MAX_OUTPUT_CHARS=100000
DEFAULT_RETRIES=0
JSON_REPAIR_RETRIES=1

AUTH_TOKEN=
ALLOW_REMOTE_BIND=0
DISABLE_AUTH_FOR_REMOTE=0
LOG_PROMPTS=0

OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_API_KEY=
OPENAI_ORG_ID=

CLI_COMMAND=
CLI_ARGS=
CLI_WORKDIR=
```

**Step 5: Install dependencies**

Run:

```bash
npm install
```

Expected: dependencies installed and `package-lock.json` created.

**Step 6: Verify**

Run:

```bash
npm run typecheck
```

Expected initially: may fail because `src/` does not exist yet. This is acceptable for Task 1.

---

### Task 2: Add configuration loader

**Status:** DONE

**Objective:** Centralize env parsing, defaults, and safety checks.

**Files:**
- Create: `src/config.ts`
- Create: `tests/config.test.ts`

**Step 1: Create `src/config.ts`**

```ts
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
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
});

function boolFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw || raw.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(env = process.env): AppConfig {
  const config = ConfigSchema.parse({
    host: env.HOST || '127.0.0.1',
    port: intFromEnv('PORT', 8787),
    provider: env.PROVIDER || 'mock',
    defaultModel: env.DEFAULT_MODEL || 'gpt-5.1-codex-max',

    globalMaxConcurrency: intFromEnv('GLOBAL_MAX_CONCURRENCY', 20),
    globalMaxQueueSize: intFromEnv('GLOBAL_MAX_QUEUE_SIZE', 1000),
    defaultProviderMaxConcurrency: intFromEnv('DEFAULT_PROVIDER_MAX_CONCURRENCY', 4),

    mockMaxConcurrency: intFromEnv('MOCK_MAX_CONCURRENCY', 100),
    openaiCompatibleMaxConcurrency: intFromEnv('OPENAI_COMPATIBLE_MAX_CONCURRENCY', 10),
    cliSubprocessMaxConcurrency: intFromEnv('CLI_SUBPROCESS_MAX_CONCURRENCY', 2),

    requestTimeoutMs: intFromEnv('REQUEST_TIMEOUT_MS', 300000),
    maxBodySize: env.MAX_BODY_SIZE || '4mb',
    maxOutputChars: intFromEnv('MAX_OUTPUT_CHARS', 100000),
    defaultRetries: intFromEnv('DEFAULT_RETRIES', 0),

    authToken: env.AUTH_TOKEN || undefined,
    allowRemoteBind: boolFromEnv('ALLOW_REMOTE_BIND', false),
    disableAuthForRemote: boolFromEnv('DISABLE_AUTH_FOR_REMOTE', false),
    logPrompts: boolFromEnv('LOG_PROMPTS', false),

    openaiBaseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    openaiApiKey: env.OPENAI_API_KEY || undefined,
    openaiOrgId: env.OPENAI_ORG_ID || undefined,

    cliCommand: env.CLI_COMMAND || undefined,
    cliArgs: env.CLI_ARGS ? env.CLI_ARGS.split(',').map(s => s.trim()).filter(Boolean) : [],
    cliWorkdir: env.CLI_WORKDIR || undefined,
  });

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.allowRemoteBind) {
    throw new Error('Remote bind requires ALLOW_REMOTE_BIND=1');
  }

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.authToken && !config.disableAuthForRemote) {
    throw new Error('Remote bind requires AUTH_TOKEN unless DISABLE_AUTH_FOR_REMOTE=1');
  }

  return config;
}
```

**Step 2: Create `tests/config.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses safe local defaults', () => {
    const cfg = loadConfig({});
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(8787);
    expect(cfg.provider).toBe('mock');
    expect(cfg.globalMaxConcurrency).toBe(20);
  });

  it('rejects remote bind without explicit opt in', () => {
    expect(() => loadConfig({ HOST: '0.0.0.0' })).toThrow(/ALLOW_REMOTE_BIND/);
  });

  it('requires auth token for remote bind unless disabled', () => {
    expect(() => loadConfig({ HOST: '0.0.0.0', ALLOW_REMOTE_BIND: '1' })).toThrow(/AUTH_TOKEN/);
  });

  it('allows remote bind with auth token', () => {
    const cfg = loadConfig({ HOST: '0.0.0.0', ALLOW_REMOTE_BIND: '1', AUTH_TOKEN: 'test-token' });
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.authToken).toBe('test-token');
  });
});
```

**Step 3: Verify**

Run:

```bash
npm test -- tests/config.test.ts
```

Expected: tests pass.

---

### Task 3: Define API schemas and error helpers

**Status:** DONE

**Objective:** Add shared request/response validation and structured errors.

**Files:**
- Create: `src/api/schemas.ts`
- Create: `src/api/errors.ts`
- Create: `tests/api.complete.test.ts`

**Step 1: Create `src/api/schemas.ts`**

```ts
import { z } from 'zod';

export const CompleteRequestSchema = z.object({
  system: z.string().optional(),
  prompt: z.string().min(1),
  model: z.string().optional(),
  provider: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  maxCompletionTokens: z.number().int().positive().optional(),
  responseFormat: z.enum(['text', 'json']).default('text'),
  timeoutMs: z.number().int().positive().optional(),
  retries: z.number().int().min(0).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  extraBody: z.record(z.string(), z.unknown()).optional(),
});

export type CompleteRequest = z.infer<typeof CompleteRequestSchema>;

export type CompleteResponse = {
  text: string;
  finishReason: string;
  provider: string;
  model?: string;
  requestId: string;
  latencyMs: number;
  cachedTokens?: number;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload?: unknown;
};
```

**Step 2: Create `src/api/errors.ts`**

```ts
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
```

**Step 3: Verify**

Run:

```bash
npm run typecheck
```

Expected: no TypeScript errors after later tasks wire files together. If it fails because unrelated files do not exist yet, proceed.

---

### Task 4: Add provider interface and mock provider

**Status:** DONE

**Objective:** Implement the first deterministic provider and the shared provider contract.

**Files:**
- Create: `src/providers/Provider.ts`
- Create: `src/providers/mock.ts`
- Create: `tests/provider.mock.test.ts`

**Step 1: Create `src/providers/Provider.ts`**

```ts
export type ProviderConcurrencyMode =
  | 'stateless-http'
  | 'fresh-process-per-request'
  | 'persistent-worker-pool'
  | 'single-flight';

export type ProviderRequest = {
  requestId: string;
  system?: string;
  prompt: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  maxCompletionTokens?: number;
  responseFormat: 'text' | 'json';
  timeoutMs: number;
  metadata?: Record<string, unknown>;
  extraBody?: Record<string, unknown>;
};

export type ProviderResponse = {
  text: string;
  finishReason: string;
  model?: string;
  cachedTokens?: number;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    totalTokens?: number | null;
  };
  payload?: unknown;
};

export interface Provider {
  name: string;
  mode: ProviderConcurrencyMode;
  maxConcurrency: number;
  health(): Promise<{ ok: boolean; detail?: string }>;
  complete(request: ProviderRequest): Promise<ProviderResponse>;
}
```

**Step 2: Create `src/providers/mock.ts`**

```ts
import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export function createMockProvider(maxConcurrency = 100): Provider {
  return {
    name: 'mock',
    mode: 'stateless-http',
    maxConcurrency,
    async health() {
      return { ok: true, detail: 'mock provider ready' };
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      const ids = [...request.prompt.matchAll(/id:\s*(\d+)/g)].map(match => Number(match[1]));

      if (ids.length > 0) {
        const response = ids.map(id => ({
          signal_id: id,
          task_family: 'mock task family',
          function_group: 'mock function group',
          actor_role_normalized: 'mock actor',
          actor_department: 'operations',
          actor_seniority: 'unknown',
          buyer_role_normalized: 'operations manager',
          industry_bucket: 'real estate and property management',
          category_slug: null,
          object_artifact_type: 'property record',
          trigger_event_type: 'mock trigger',
          source_system_type: 'source system',
          destination_system_type: 'destination system',
          system_boundary: 'source system → destination system',
          failure_mode_type: 'manual re-entry',
          workaround_type: 'spreadsheet workaround',
          data_shape: 'semi-structured',
          current_tool_category: 'spreadsheet',
          compliance_impact: 0,
          financial_impact: 0,
          customer_impact: 0,
          wedge_context_phrase: 'mock wedge context',
          confidence: 0.75,
          rationale: 'Mock gateway response for integration testing.',
        }));

        return {
          text: JSON.stringify(response),
          finishReason: 'stop',
          model: request.model,
          cachedTokens: 0,
          usage: { inputTokens: null, outputTokens: null, totalTokens: null },
          payload: { provider: 'mock', signalCount: ids.length },
        };
      }

      return {
        text: `Mock response for: ${request.prompt.slice(0, 120)}`,
        finishReason: 'stop',
        model: request.model,
        cachedTokens: 0,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
        payload: { provider: 'mock' },
      };
    },
  };
}
```

**Step 3: Create `tests/provider.mock.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { createMockProvider } from '../src/providers/mock.js';

describe('mock provider', () => {
  it('returns simple mock text', async () => {
    const provider = createMockProvider();
    const result = await provider.complete({
      requestId: 'req_test',
      prompt: 'Say hello',
      responseFormat: 'text',
      timeoutMs: 1000,
    });
    expect(result.text).toContain('Mock response');
    expect(result.finishReason).toBe('stop');
  });

  it('returns signal facet JSON when prompt contains ids', async () => {
    const provider = createMockProvider();
    const result = await provider.complete({
      requestId: 'req_test',
      prompt: 'id: 123\nid: 456',
      responseFormat: 'json',
      timeoutMs: 1000,
    });
    const parsed = JSON.parse(result.text);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].signal_id).toBe(123);
    expect(parsed[1].signal_id).toBe(456);
  });
});
```

**Step 4: Verify**

Run:

```bash
npm test -- tests/provider.mock.test.ts
```

Expected: tests pass.

---

### Task 5: Add provider registry

**Status:** DONE

**Objective:** Create providers from config and reject unknown provider names clearly.

**Files:**
- Create: `src/providers/registry.ts`
- Test: extend `tests/provider.mock.test.ts` or create `tests/provider.registry.test.ts`

**Step 1: Create `src/providers/registry.ts`**

```ts
import type { AppConfig } from '../config.js';
import { GatewayError } from '../api/errors.js';
import type { Provider } from './Provider.js';
import { createMockProvider } from './mock.js';

export function createProviders(config: AppConfig): Map<string, Provider> {
  const providers = new Map<string, Provider>();
  providers.set('mock', createMockProvider(config.mockMaxConcurrency));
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
```

**Step 2: Verify**

Run:

```bash
npm run typecheck
npm test
```

Expected: tests pass.

---

### Task 6: Add provider scheduler with provider-specific concurrency

**Status:** DONE

**Objective:** Implement queueing and concurrency control without blocking safe providers behind unsafe ones.

**Files:**
- Create: `src/queue/ProviderScheduler.ts`
- Create: `tests/queue.test.ts`

**Step 1: Create `src/queue/ProviderScheduler.ts`**

```ts
import { GatewayError } from '../api/errors.js';
import type { Provider, ProviderRequest, ProviderResponse } from '../providers/Provider.js';

type QueueItem = {
  request: ProviderRequest;
  resolve: (value: ProviderResponse) => void;
  reject: (reason: unknown) => void;
};

export type ProviderStats = {
  running: number;
  queued: number;
  completed: number;
  failed: number;
  rejected: number;
  maxConcurrency: number;
  mode: string;
};

export class ProviderScheduler {
  private queues = new Map<string, QueueItem[]>();
  private running = new Map<string, number>();
  private completed = new Map<string, number>();
  private failed = new Map<string, number>();
  private rejected = new Map<string, number>();

  constructor(
    private providers: Map<string, Provider>,
    private globalMaxQueueSize: number,
  ) {}

  async execute(providerName: string, request: ProviderRequest): Promise<ProviderResponse> {
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new GatewayError('PROVIDER_UNAVAILABLE', `Unknown provider '${providerName}'`, 400);
    }

    const totalQueued = [...this.queues.values()].reduce((sum, queue) => sum + queue.length, 0);
    if (totalQueued >= this.globalMaxQueueSize) {
      this.bump(this.rejected, providerName);
      throw new GatewayError('QUEUE_FULL', 'Gateway queue is full', 503);
    }

    return new Promise((resolve, reject) => {
      const queue = this.queues.get(providerName) || [];
      queue.push({ request, resolve, reject });
      this.queues.set(providerName, queue);
      this.pump(providerName);
    });
  }

  stats(): Record<string, ProviderStats> {
    const out: Record<string, ProviderStats> = {};
    for (const [name, provider] of this.providers) {
      out[name] = {
        running: this.running.get(name) || 0,
        queued: this.queues.get(name)?.length || 0,
        completed: this.completed.get(name) || 0,
        failed: this.failed.get(name) || 0,
        rejected: this.rejected.get(name) || 0,
        maxConcurrency: provider.maxConcurrency,
        mode: provider.mode,
      };
    }
    return out;
  }

  private pump(providerName: string): void {
    const provider = this.providers.get(providerName);
    if (!provider) return;

    const running = this.running.get(providerName) || 0;
    if (running >= provider.maxConcurrency) return;

    const queue = this.queues.get(providerName) || [];
    const item = queue.shift();
    if (!item) return;

    this.queues.set(providerName, queue);
    this.running.set(providerName, running + 1);

    provider.complete(item.request)
      .then(result => {
        this.bump(this.completed, providerName);
        item.resolve(result);
      })
      .catch(err => {
        this.bump(this.failed, providerName);
        item.reject(err);
      })
      .finally(() => {
        this.running.set(providerName, Math.max(0, (this.running.get(providerName) || 1) - 1));
        this.pump(providerName);
      });

    this.pump(providerName);
  }

  private bump(map: Map<string, number>, providerName: string): void {
    map.set(providerName, (map.get(providerName) || 0) + 1);
  }
}
```

**Step 2: Create `tests/queue.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import type { Provider } from '../src/providers/Provider.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('ProviderScheduler', () => {
  it('respects provider maxConcurrency', async () => {
    let active = 0;
    let maxActive = 0;
    const provider: Provider = {
      name: 'test',
      mode: 'stateless-http',
      maxConcurrency: 2,
      async health() { return { ok: true }; },
      async complete() {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(20);
        active -= 1;
        return { text: 'ok', finishReason: 'stop' };
      },
    };
    const scheduler = new ProviderScheduler(new Map([['test', provider]]), 100);
    await Promise.all(Array.from({ length: 6 }, (_, i) => scheduler.execute('test', {
      requestId: `req_${i}`,
      prompt: 'x',
      responseFormat: 'text',
      timeoutMs: 1000,
    })));
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});
```

**Step 3: Verify**

Run:

```bash
npm test -- tests/queue.test.ts
```

Expected: tests pass.

---

### Task 7: Add output normalization and JSON helpers

**Status:** DONE

**Objective:** Support clean text responses and optional JSON response validation/extraction.

**Files:**
- Create: `src/output/json.ts`
- Create: `src/output/normalize.ts`
- Create: `tests/output.json.test.ts`

**Step 1: Create `src/output/json.ts`**

```ts
import { GatewayError } from '../api/errors.js';

export function extractJsonText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();

  return trimmed;
}

export function assertValidJsonText(text: string): string {
  const extracted = extractJsonText(text);
  try {
    JSON.parse(extracted);
    return extracted;
  } catch (err) {
    throw new GatewayError(
      'JSON_PARSE_FAILED',
      `Provider returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}
```

**Step 2: Create `src/output/normalize.ts`**

```ts
import type { CompleteResponse } from '../api/schemas.js';
import type { ProviderResponse } from '../providers/Provider.js';
import { assertValidJsonText } from './json.js';

export function normalizeProviderResponse(args: {
  providerName: string;
  requestId: string;
  startedAt: number;
  responseFormat: 'text' | 'json';
  response: ProviderResponse;
}): CompleteResponse {
  const text = args.responseFormat === 'json'
    ? assertValidJsonText(args.response.text)
    : args.response.text.trim();

  return {
    text,
    finishReason: args.response.finishReason || 'stop',
    provider: args.providerName,
    model: args.response.model,
    requestId: args.requestId,
    latencyMs: Date.now() - args.startedAt,
    cachedTokens: args.response.cachedTokens,
    usage: args.response.usage,
    payload: args.response.payload,
  };
}
```

**Step 3: Create `tests/output.json.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { assertValidJsonText, extractJsonText } from '../src/output/json.js';

describe('json output helpers', () => {
  it('accepts raw JSON', () => {
    expect(assertValidJsonText('{"ok":true}')).toBe('{"ok":true}');
  });

  it('extracts fenced JSON', () => {
    expect(extractJsonText('```json\n{"ok":true}\n```')).toBe('{"ok":true}');
  });

  it('rejects malformed JSON', () => {
    expect(() => assertValidJsonText('{bad')).toThrow(/invalid JSON/i);
  });
});
```

**Step 4: Verify**

Run:

```bash
npm test -- tests/output.json.test.ts
```

Expected: tests pass.

---

### Task 8: Add auth middleware

**Status:** DONE

**Objective:** Enforce optional bearer auth consistently.

**Files:**
- Create: `src/api/auth.ts`
- Create: `tests/api.auth.test.ts`

**Step 1: Create `src/api/auth.ts`**

```ts
import type { FastifyRequest } from 'fastify';
import { GatewayError } from './errors.js';

export function assertAuthorized(req: FastifyRequest, authToken?: string): void {
  if (!authToken) return;
  const header = req.headers.authorization;
  if (!header || header !== `Bearer ${authToken}`) {
    throw new GatewayError('UNAUTHORIZED', 'Missing or invalid bearer token', 401);
  }
}
```

**Step 2: Verify later through route tests**

Run after server routes are implemented:

```bash
npm test -- tests/api.auth.test.ts
```

---

### Task 9: Add Fastify server and routes

**Status:** DONE

**Objective:** Expose `/health`, `/status`, and `/complete` over HTTP.

**Files:**
- Create: `src/server.ts`
- Create: `src/api/routes.ts`
- Create: `tests/api.health.test.ts`
- Modify: `tests/api.complete.test.ts`

**Step 1: Create `src/server.ts`**

```ts
import Fastify from 'fastify';
import type { AppConfig } from './config.js';
import { registerRoutes } from './api/routes.js';
import type { Provider } from './providers/Provider.js';
import { ProviderScheduler } from './queue/ProviderScheduler.js';

export function buildServer(args: {
  config: AppConfig;
  providers: Map<string, Provider>;
  scheduler: ProviderScheduler;
  startedAt: Date;
}) {
  const app = Fastify({
    logger: false,
    bodyLimit: parseBodyLimit(args.config.maxBodySize),
  });

  registerRoutes(app, args);
  return app;
}

function parseBodyLimit(value: string): number {
  const match = value.match(/^(\d+)(kb|mb)?$/i);
  if (!match) return 4 * 1024 * 1024;
  const n = Number(match[1]);
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'kb') return n * 1024;
  if (unit === 'mb') return n * 1024 * 1024;
  return n;
}
```

**Step 2: Create `src/api/routes.ts`**

```ts
import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import type { AppConfig } from '../config.js';
import { errorBody, GatewayError } from './errors.js';
import { CompleteRequestSchema } from './schemas.js';
import type { Provider } from '../providers/Provider.js';
import type { ProviderScheduler } from '../queue/ProviderScheduler.js';
import { normalizeProviderResponse } from '../output/normalize.js';
import { assertAuthorized } from './auth.js';

export function registerRoutes(app: FastifyInstance, args: {
  config: AppConfig;
  providers: Map<string, Provider>;
  scheduler: ProviderScheduler;
  startedAt: Date;
}) {
  app.get('/health', async () => ({
    ok: true,
    service: 'local-llm-gateway',
    version: '0.1.0',
    provider: args.config.provider,
    uptimeSec: Math.floor((Date.now() - args.startedAt.getTime()) / 1000),
  }));

  app.get('/status', async () => ({
    ok: true,
    startedAt: args.startedAt.toISOString(),
    providers: args.scheduler.stats(),
  }));

  app.post('/complete', async (req, reply) => {
    const requestId = nanoid();
    const startedAt = Date.now();
    try {
      assertAuthorized(req, args.config.authToken);
      const parsed = CompleteRequestSchema.parse(req.body);
      const providerName = parsed.provider || args.config.provider;
      const providerResponse = await args.scheduler.execute(providerName, {
        requestId,
        system: parsed.system,
        prompt: parsed.prompt,
        model: parsed.model || args.config.defaultModel,
        temperature: parsed.temperature,
        maxTokens: parsed.maxTokens,
        maxCompletionTokens: parsed.maxCompletionTokens,
        responseFormat: parsed.responseFormat,
        timeoutMs: parsed.timeoutMs || args.config.requestTimeoutMs,
        metadata: parsed.metadata,
        extraBody: parsed.extraBody,
      });
      return normalizeProviderResponse({
        providerName,
        requestId,
        startedAt,
        responseFormat: parsed.responseFormat,
        response: providerResponse,
      });
    } catch (err) {
      if (err instanceof GatewayError) {
        reply.code(err.statusCode);
        return errorBody(err, requestId);
      }
      reply.code(500);
      return errorBody(new GatewayError('INTERNAL_ERROR', err instanceof Error ? err.message : String(err)), requestId);
    }
  });
}
```

**Step 3: Create route tests**

Create `tests/api.health.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { createProviders } from '../src/providers/registry.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

describe('GET /health', () => {
  it('returns service metadata', async () => {
    const config = loadConfig({});
    const providers = createProviders(config);
    const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
    const app = buildServer({ config, providers, scheduler, startedAt: new Date() });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe('local-llm-gateway');
  });
});
```

Create/replace `tests/api.complete.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { createProviders } from '../src/providers/registry.js';
import { ProviderScheduler } from '../src/queue/ProviderScheduler.js';

function makeApp(env = {}) {
  const config = loadConfig(env);
  const providers = createProviders(config);
  const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);
  return buildServer({ config, providers, scheduler, startedAt: new Date() });
}

describe('POST /complete', () => {
  it('rejects missing prompt', async () => {
    const app = makeApp();
    const res = await app.inject({ method: 'POST', url: '/complete', payload: {} });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe('INTERNAL_ERROR');
  });

  it('returns mock completion', async () => {
    const app = makeApp();
    const res = await app.inject({ method: 'POST', url: '/complete', payload: { prompt: 'Say hello' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toContain('Mock response');
  });
});
```

**Note:** After this task, improve validation errors to return `BAD_REQUEST` instead of `INTERNAL_ERROR` in Task 10.

**Step 4: Verify**

Run:

```bash
npm test -- tests/api.health.test.ts tests/api.complete.test.ts
```

Expected: tests pass.

---

### Task 10: Return `BAD_REQUEST` for validation failures

**Status:** DONE

**Objective:** Make malformed requests produce a clean `400 BAD_REQUEST` response.

**Files:**
- Modify: `src/api/routes.ts`
- Modify: `tests/api.complete.test.ts`

**Step 1: Patch `src/api/routes.ts` catch block**

Import `ZodError`:

```ts
import { ZodError } from 'zod';
```

Add before generic error handling:

```ts
if (err instanceof ZodError) {
  reply.code(400);
  return errorBody(new GatewayError('BAD_REQUEST', 'Invalid request body', 400, err.flatten()), requestId);
}
```

**Step 2: Update test expectation**

In `tests/api.complete.test.ts`, change missing prompt test to expect:

```ts
expect(res.statusCode).toBe(400);
expect(res.json().error.code).toBe('BAD_REQUEST');
```

**Step 3: Verify**

Run:

```bash
npm test -- tests/api.complete.test.ts
```

Expected: tests pass.

---

### Task 11: Add CLI entrypoint

**Status:** DONE

**Objective:** Start the server and support one-shot completion from the command line.

**Files:**
- Create: `src/index.ts`

**Step 1: Create `src/index.ts`**

```ts
#!/usr/bin/env node
import { loadConfig } from './config.js';
import { buildServer } from './server.js';
import { createProviders } from './providers/registry.js';
import { ProviderScheduler } from './queue/ProviderScheduler.js';

async function main() {
  const command = process.argv[2] || 'start';
  const config = loadConfig();
  const providers = createProviders(config);
  const scheduler = new ProviderScheduler(providers, config.globalMaxQueueSize);

  if (command === 'start') {
    const app = buildServer({ config, providers, scheduler, startedAt: new Date() });
    await app.listen({ host: config.host, port: config.port });
    console.log(`local-llm-gateway listening at http://${config.host}:${config.port}`);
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
```

**Step 2: Verify**

Run:

```bash
npm run smoke:mock
```

Expected output contains:

```text
Mock response
```

Run server manually:

```bash
npm run dev
```

In another shell:

```bash
curl -s http://127.0.0.1:8787/health
```

Expected JSON includes:

```json
{"ok":true,"service":"local-llm-gateway"}
```

---

### Task 12: Add OpenAI-compatible provider

**Status:** DONE

**Objective:** Support real HTTP LLM providers through an OpenAI-compatible chat completions API.

**Files:**
- Create: `src/providers/openai-compatible.ts`
- Modify: `src/providers/registry.ts`
- Create: `tests/provider.openai-compatible.test.ts`

**Step 1: Create `src/providers/openai-compatible.ts`**

```ts
import { GatewayError } from '../api/errors.js';
import type { Provider, ProviderRequest, ProviderResponse } from './Provider.js';

export function createOpenAICompatibleProvider(args: {
  baseUrl: string;
  apiKey?: string;
  orgId?: string;
  maxConcurrency: number;
}): Provider {
  return {
    name: 'openai-compatible',
    mode: 'stateless-http',
    maxConcurrency: args.maxConcurrency,
    async health() {
      return { ok: Boolean(args.baseUrl), detail: args.baseUrl };
    },
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      if (!args.apiKey) {
        throw new GatewayError('PROVIDER_UNAVAILABLE', 'OPENAI_API_KEY is required for openai-compatible provider', 503);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), request.timeoutMs);
      try {
        const res = await fetch(`${args.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${args.apiKey}`,
            ...(args.orgId ? { 'openai-organization': args.orgId } : {}),
          },
          body: JSON.stringify({
            model: request.model,
            messages: [
              ...(request.system ? [{ role: 'system', content: request.system }] : []),
              { role: 'user', content: request.prompt },
            ],
            temperature: request.temperature ?? 0,
            max_tokens: request.maxTokens || request.maxCompletionTokens,
            ...(request.extraBody || {}),
          }),
        });

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          if (res.status === 429) {
            throw new GatewayError('PROVIDER_RATE_LIMITED', body || 'Provider rate limited request', 429);
          }
          throw new GatewayError('PROVIDER_ERROR', `Provider returned ${res.status}: ${body || res.statusText}`, 502);
        }

        const payload = await res.json() as any;
        const choice = payload.choices?.[0];
        const text = String(choice?.message?.content || '').trim();
        if (!text) throw new GatewayError('PROVIDER_BAD_RESPONSE', 'Provider returned empty content', 502, payload);
        return {
          text,
          finishReason: choice?.finish_reason || 'stop',
          model: payload.model || request.model,
          cachedTokens: 0,
          usage: {
            inputTokens: payload.usage?.prompt_tokens ?? null,
            outputTokens: payload.usage?.completion_tokens ?? null,
            totalTokens: payload.usage?.total_tokens ?? null,
          },
          payload,
        };
      } catch (err) {
        if (err instanceof GatewayError) throw err;
        if (err instanceof Error && err.name === 'AbortError') {
          throw new GatewayError('REQUEST_TIMEOUT', `Request timed out after ${request.timeoutMs}ms`, 504);
        }
        throw new GatewayError('PROVIDER_ERROR', err instanceof Error ? err.message : String(err), 502);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
```

**Step 2: Register provider**

Modify `src/providers/registry.ts`:

```ts
import { createOpenAICompatibleProvider } from './openai-compatible.js';
```

Add:

```ts
providers.set('openai-compatible', createOpenAICompatibleProvider({
  baseUrl: config.openaiBaseUrl,
  apiKey: config.openaiApiKey,
  orgId: config.openaiOrgId,
  maxConcurrency: config.openaiCompatibleMaxConcurrency,
}));
```

**Step 3: Write mocked tests**

Mock `global.fetch` in `tests/provider.openai-compatible.test.ts` and verify:

- sends `system` and `prompt` as messages.
- returns normalized text.
- rejects missing API key.
- maps HTTP 429 to `PROVIDER_RATE_LIMITED`.

**Step 4: Verify**

Run:

```bash
npm test -- tests/provider.openai-compatible.test.ts
```

Expected: tests pass without real API calls.

---

### Task 13: Add CLI subprocess provider

**Status:** DONE

**Objective:** Support local command-line completion providers safely with bounded concurrency and process isolation.

**Files:**
- Create: `src/providers/cli-subprocess.ts`
- Modify: `src/providers/registry.ts`
- Create: `examples/fake-cli-provider.js`
- Create: `tests/provider.cli-subprocess.test.ts`

**Implementation requirements:**

- Use `spawn`, not `exec`.
- Do not interpolate shell strings.
- Pass prompt JSON through stdin.
- Capture stdout/stderr.
- Kill process on timeout.
- Enforce `maxOutputChars`.
- Use a fresh temp directory per request unless `CLI_WORKDIR` is set.
- Return structured errors.

**Provider mode:**

```ts
mode: 'fresh-process-per-request'
```

**Example fake CLI:**

```js
#!/usr/bin/env node
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  const req = JSON.parse(input);
  process.stdout.write(JSON.stringify({
    text: `fake cli response: ${req.prompt}`,
    finishReason: 'stop'
  }));
});
```

**Verification:**

Run:

```bash
npm test -- tests/provider.cli-subprocess.test.ts
```

Expected: subprocess provider executes fake CLI, enforces timeout, and returns text.

---

### Task 14: Add status metrics and logging

**Status:** DONE

**Objective:** Make gateway behavior visible without leaking prompts/secrets.

**Files:**
- Create: `src/logging/logger.ts`
- Create: `src/logging/redact.ts`
- Create: `src/metrics/metrics.ts`
- Modify: `src/api/routes.ts`
- Modify: `src/queue/ProviderScheduler.ts`

**Requirements:**

- Log request start/end with requestId, provider, latency, finishReason.
- Do not log prompts unless `LOG_PROMPTS=1`.
- Redact env-like secret names: `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `COOKIE`, `AUTH`.
- `/status` returns provider stats.

**Verification:**

Run:

```bash
npm test
npm run typecheck
```

Expected: tests pass.

---

### Task 15: Add README and integration examples

**Status:** DONE

**Objective:** Document quick start, API contract, provider config, security, and `g2-scraper` usage.

**Files:**
- Create: `README.md`
- Create: `examples/curl-complete.sh`
- Create: `examples/g2-scraper.env.example`
- Create: `examples/node-client.js`

**README sections:**

1. What is `local-llm-gateway`?
2. What it is not.
3. Quick start.
4. HTTP API.
5. Provider configuration.
6. Concurrency model.
7. Security defaults.
8. `g2-scraper` integration.
9. Troubleshooting.

**`g2-scraper` example:**

```bash
SIGNAL_BACKEND=codex-harness \
CODEX_HARNESS_URL=http://127.0.0.1:8787/complete \
node scripts/enrich-signal-facets.js \
  --industry-profile real-estate-property \
  --limit 1 \
  --batch-size 1 \
  --concurrency 1 \
  --debug
```

Note: `g2-scraper` can keep the backend name `codex-harness` temporarily for compatibility even though the standalone project is named `local-llm-gateway`.

**Verification:**

Run:

```bash
test -f README.md
test -f examples/g2-scraper.env.example
```

Expected: both files exist.

---

### Task 16: End-to-end mock verification with `g2-scraper`

**Status:** DONE

**Objective:** Prove the standalone gateway can replace the in-repo mock script for `g2-scraper` smoke testing.

**Files:**
- No code changes required unless bugs are found.

**Step 1: Start gateway**

From `/mnt/shared/projects/local-llm-gateway`:

```bash
npm run dev
```

Expected:

```text
local-llm-gateway listening at http://127.0.0.1:8787
```

**Step 2: Health check**

```bash
curl -fsS http://127.0.0.1:8787/health
```

Expected JSON includes:

```json
{"ok":true,"service":"local-llm-gateway"}
```

**Step 3: Run `g2-scraper` smoke test**

From `/mnt/shared/projects/g2-scraper`:

```bash
SIGNAL_BACKEND=codex-harness \
CODEX_HARNESS_URL=http://127.0.0.1:8787/complete \
node scripts/enrich-signal-facets.js \
  --industry-profile real-estate-property \
  --limit 1 \
  --batch-size 1 \
  --concurrency 1 \
  --debug
```

Expected:

```text
Inserted: 1
Errors:   0
```

**Step 4: Clean mock row**

From `/mnt/shared/projects/g2-scraper`:

```bash
node - <<'NODE'
const db = require('./db');
db.initSchema();
const result = db.getDb().prepare("DELETE FROM signal_facets WHERE task_family = 'mock task family'").run();
console.log('deleted mock rows:', result.changes);
NODE
```

Expected:

```text
deleted mock rows: 1
```

---

### Task 17: Full verification suite

**Status:** DONE

**Objective:** Prove the standalone gateway is ready for initial review.

**Files:**
- All files.

**Run:**

```bash
npm run typecheck
npm test
npm run build
npm run smoke:mock
```

Expected:

- TypeScript passes.
- Vitest passes.
- Build emits `dist/`.
- Smoke command prints mock response.

---

### Task 18: Commit initial implementation

**Status:** DONE

**Objective:** Save the standalone project in a clean first commit.

**Run:**

```bash
git init
git add .
git commit -m "feat: initialize local llm gateway"
```

Expected:

```text
[main <hash>] feat: initialize local llm gateway
```

---

## Future Provider Investigation Tasks

These are intentionally deferred until the gateway contract, concurrency scheduler, and mock/OpenAI-compatible/subprocess providers are stable.

### Future Task A: Hermes adapter investigation

**Status:** DEFERRED

Research whether Hermes exposes a stable local API for stateless completions. If it does, document the request/response contract and implement `src/providers/hermes.ts`.

### Future Task B: Codex CLI adapter investigation

**Status:** DEFERRED

Research whether Codex CLI supports non-interactive, stateless completion mode with clean text/JSON output. Do not rely on private ChatGPT backend endpoints inside this project.

### Future Task C: Claude Code adapter investigation

**Status:** DEFERRED

Research whether Claude Code can be safely used as a stateless completion provider. If not, keep Claude Code integration separate as an agent-task mode, not `/complete`.

### Future Task D: Streaming API

**Status:** DEFERRED

Add `POST /stream` or Server-Sent Events only after `/complete` is stable.

---

## Acceptance Criteria

- [ ] Project exists at `/mnt/shared/projects/local-llm-gateway`.
- [ ] Runs independently from `g2-scraper`.
- [ ] Starts with `npm run dev`.
- [ ] Exposes `GET /health`.
- [ ] Exposes `GET /status`.
- [ ] Exposes `POST /complete`.
- [ ] Supports `PROVIDER=mock`.
- [ ] Supports `PROVIDER=openai-compatible` with mocked tests.
- [ ] Supports `PROVIDER=cli-subprocess` with fake CLI tests.
- [ ] Uses local-only bind by default.
- [ ] Optional bearer auth works.
- [ ] Supports provider-specific concurrency.
- [ ] Supports global queue limits.
- [ ] Enforces request timeouts.
- [ ] Enforces child-process timeout/kill for subprocess provider.
- [ ] Returns structured errors.
- [ ] Has deterministic tests that do not spend tokens.
- [ ] Can be called from `g2-scraper` using `CODEX_HARNESS_URL=http://127.0.0.1:8787/complete`.
- [ ] Does not include provider secrets.
- [ ] Documents provider setup, concurrency behavior, and limitations.

---

## Notes for Implementers

- Keep the gateway provider-agnostic.
- Do not hard-code Codex or Hermes behavior into the core.
- Do not call undocumented ChatGPT/Codex backend APIs directly.
- Prefer boring HTTP adapters and explicit provider contracts.
- For CLI-backed providers, concurrency comes from isolated workers, not shared mutable sessions.
- Start with mock/OpenAI-compatible/subprocess. Add Hermes/Codex/Claude only after proving a reliable integration point.
