# local-llm-gateway

A standalone, provider-agnostic local HTTP gateway for LLM completion requests.
Scripts call a stable `/complete` JSON contract; the gateway routes to a chosen
provider with provider-specific concurrency, queueing, timeouts, and structured
output handling.

## What it is

- Local-only HTTP gateway (`127.0.0.1` by default).
- One stable contract: `POST /complete`.
- Pluggable providers: `mock`, `openai-compatible`, `cli-subprocess`, `standalone-codex`.
- Per-provider concurrency caps + global queue + request timeouts.
- Deterministic mock provider for tests that do not spend tokens.

## What it is not

- Not branded around any single provider (Codex, ChatGPT, Claude, Hermes, etc.).
- Not a streaming API yet (`POST /stream` is deferred).
- Not a multi-tenant SaaS — there is one optional bearer token.
- Does not call provider-specific/vendor backends unless you explicitly select a
  provider that does so (for example `standalone-codex`).

## Quick start

```bash
npm install
npm run dev
```

In another shell:

```bash
curl -fsS http://127.0.0.1:8787/health
curl -fsS http://127.0.0.1:8787/status
curl -fsS http://127.0.0.1:8787/complete \
  -H 'content-type: application/json' \
  -d '{"prompt":"Say hello"}'
```

The default provider is `mock`, so no API keys are required to smoke-test.

## HTTP API

### `GET /health`

```json
{ "ok": true, "service": "local-llm-gateway", "version": "0.1.0",
  "provider": "mock", "uptimeSec": 12 }
```

### `GET /status`

```json
{
  "ok": true,
  "startedAt": "2026-04-28T00:00:00.000Z",
  "global": { "running": 0, "queued": 0, "completed": 0, "failed": 0, "rejected": 0 },
  "providers": {
    "mock": { "mode": "stateless-http", "running": 0, "queued": 0, "maxConcurrency": 100, ... }
  }
}
```

### `POST /complete`

Request:

```ts
{
  system?: string,
  prompt: string,
  model?: string,
  provider?: string,        // override config PROVIDER
  temperature?: number,
  maxTokens?: number,
  maxCompletionTokens?: number,
  responseFormat?: 'text' | 'json',
  timeoutMs?: number,
  retries?: number,
  metadata?: Record<string, unknown>,
  extraBody?: Record<string, unknown>
}
```

Success response:

```ts
{
  text: string,
  finishReason: string,
  provider: string,
  model?: string,
  requestId: string,
  latencyMs: number,
  cachedTokens?: number,
  usage?: { inputTokens, outputTokens, totalTokens },
  payload?: unknown
}
```

Error response:

```ts
{
  error: {
    code: 'BAD_REQUEST' | 'UNAUTHORIZED' | 'QUEUE_FULL' | 'REQUEST_TIMEOUT'
        | 'PROVIDER_UNAVAILABLE' | 'PROVIDER_RATE_LIMITED' | 'PROVIDER_ERROR'
        | 'PROVIDER_BAD_RESPONSE' | 'JSON_PARSE_FAILED' | 'OUTPUT_TOO_LARGE'
        | 'INTERNAL_ERROR',
    message: string,
    requestId?: string,
    details?: unknown
  }
}
```

## Provider configuration

Configure with environment variables (see `.env.example`).

### `mock` (default)

No configuration. Returns deterministic text or signal-facet JSON when the
prompt contains `id: <number>` lines.

### `openai-compatible`

Routes to any OpenAI-compatible Chat Completions endpoint.

```bash
PROVIDER=openai-compatible
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_API_KEY=sk-...
OPENAI_ORG_ID=...
OPENAI_COMPATIBLE_MAX_CONCURRENCY=10
```

### `standalone-codex`

Routes to Codex using this gateway's app-owned standalone Codex auth file. This
provider uses `src/auth/codex-auth.ts` for token loading/refresh and does not
read or write `~/.codex/auth.json` or any Hermes auth file.

#### Authenticate

Run a one-time device-code login to create the gateway-owned auth file:

```bash
STANDALONE_CODEX_HOME=~/.local-llm-gateway \
npx tsx -e "import { loginStandaloneCodex, resolveCodexAuthPaths } from './src/auth/codex-auth.ts'; (async () => { const paths = resolveCodexAuthPaths({ appName: 'local-llm-gateway', homeEnvVar: 'STANDALONE_CODEX_HOME', authFile: process.env.STANDALONE_CODEX_AUTH_FILE }); await loginStandaloneCodex({ paths, printFn: console.log }); console.log('Saved standalone Codex auth to ' + paths.authFile); })();"
```

The command prints a browser verification URL and user code. After approving in
the browser, credentials are saved to
`~/.local-llm-gateway/codex-auth.json` with `0600` permissions. Use
`STANDALONE_CODEX_AUTH_FILE=/absolute/path/codex-auth.json` if you want an
explicit app-owned file path instead of `STANDALONE_CODEX_HOME`.

Check whether auth is configured without printing secrets:

```bash
STANDALONE_CODEX_HOME=~/.local-llm-gateway \
npx tsx -e "import { getStandaloneCodexAuthStatus, resolveCodexAuthPaths } from './src/auth/codex-auth.ts'; (async () => { const paths = resolveCodexAuthPaths({ appName: 'local-llm-gateway', homeEnvVar: 'STANDALONE_CODEX_HOME', authFile: process.env.STANDALONE_CODEX_AUTH_FILE }); console.log(await getStandaloneCodexAuthStatus(paths)); })();"
```

#### Run the gateway with standalone Codex

```bash
PROVIDER=standalone-codex
DEFAULT_MODEL=gpt-5.1-codex-max
STANDALONE_CODEX_HOME=~/.local-llm-gateway
# or: STANDALONE_CODEX_AUTH_FILE=/absolute/path/codex-auth.json
STANDALONE_CODEX_MAX_CONCURRENCY=1
STANDALONE_CODEX_REFRESH_IF_EXPIRING=1
STANDALONE_CODEX_REFRESH_SKEW_SECONDS=300
npm run dev
```

Optional overrides for non-default endpoints/testing:

```bash
STANDALONE_CODEX_BASE_URL=https://chatgpt.com/backend-api/codex
STANDALONE_CODEX_TOKEN_URL=...
STANDALONE_CODEX_CLIENT_ID=...
```

`responseFormat: 'json'` maps to the Codex Responses JSON-object format;
`maxTokens` / `maxCompletionTokens` map to `max_output_tokens`, and `extraBody`
is merged into the Responses request body for provider-specific options such as
reasoning settings.

### `cli-subprocess`

Spawns a fresh subprocess per request and pipes the request as JSON on stdin.
The CLI must respond on stdout with either plain text or JSON of the form
`{ "text": "...", "finishReason": "stop" }`.

```bash
PROVIDER=cli-subprocess
CLI_COMMAND=/usr/bin/node
CLI_ARGS=examples/fake-cli-provider.js
CLI_WORKDIR=                 # optional; defaults to a fresh temp dir per request
CLI_SUBPROCESS_MAX_CONCURRENCY=2
```

## Concurrency model

Each provider declares its own concurrency mode:

| Mode                          | Use case                                 |
|-------------------------------|------------------------------------------|
| `stateless-http`              | OpenAI-compatible HTTP APIs              |
| `fresh-process-per-request`   | Subprocess-backed CLIs (isolated workdir)|
| `persistent-worker-pool`      | Future: long-lived worker pools          |
| `single-flight`               | Future: unsafe providers                 |

The scheduler enforces the provider's `maxConcurrency` independently of other
providers. Excess requests queue up to `GLOBAL_MAX_QUEUE_SIZE`. When the queue
is full, the gateway rejects with `QUEUE_FULL`.

## Security defaults

- Binds to `127.0.0.1`. Remote bind requires both `ALLOW_REMOTE_BIND=1` and an
  `AUTH_TOKEN` (unless `DISABLE_AUTH_FOR_REMOTE=1` is set explicitly).
- Optional bearer auth via `AUTH_TOKEN`; clients must send
  `Authorization: Bearer <token>`.
- Prompts are NOT logged unless `LOG_PROMPTS=1`.
- Logs redact env-style secret names (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`,
  `COOKIE`, `AUTH`).
- `cli-subprocess` provider uses `spawn` (no shell), enforces stdout size cap,
  and kills the process on timeout.

## `g2-scraper` integration

`g2-scraper` can call the gateway via the existing `codex-harness` backend
shim by pointing `CODEX_HARNESS_URL` at this service:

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

See `examples/g2-scraper.env.example` for a copy-paste env file.

## Troubleshooting

- **`UNAUTHORIZED`** — `AUTH_TOKEN` is set but the client did not send a matching
  `Authorization: Bearer <token>` header.
- **`PROVIDER_UNAVAILABLE`** — Provider missing required config: `OPENAI_API_KEY`
  for `openai-compatible`, `CLI_COMMAND` for `cli-subprocess`, or standalone
  Codex auth credentials for `standalone-codex`.
- **`QUEUE_FULL`** — Too many in-flight requests; raise `GLOBAL_MAX_QUEUE_SIZE`
  or scale down callers.
- **`REQUEST_TIMEOUT`** — The provider call exceeded `REQUEST_TIMEOUT_MS` (or
  the per-request `timeoutMs`).
- **`OUTPUT_TOO_LARGE`** — Subprocess provider stdout exceeded `MAX_OUTPUT_CHARS`.

## Scripts

```bash
npm run dev           # tsx start
npm run build         # compile to dist/
npm run start         # node dist/index.js start
npm run typecheck     # tsc --noEmit
npm test              # vitest run
npm run smoke:mock    # one-shot mock completion via the CLI
```
