# Standalone Codex Auth

`src/auth/codex-auth.ts` provides a self-contained module that lets a local app
obtain, store, refresh, and use Codex OAuth credentials without depending on
any other tool's auth state.

## Why a separate auth file

- **Don't reuse `~/.codex/auth.json`.** That file belongs to the official
  Codex CLI. Sharing it would let two tools rotate refresh tokens against each
  other and trigger `refresh_token_reused` revocation. The standalone module
  never reads or writes that file.
- **Don't reuse another app's auth file** (e.g. a Hermes session file). Each
  app should own its own credentials.
- **Use a per-app file** at `~/.<app-name>/codex-auth.json`, e.g.
  `~/.g2-scraper/codex-auth.json`, or override via an env var or explicit path.

## Resolving paths

```ts
import { resolveCodexAuthPaths } from 'local-llm-gateway/auth/codex-auth.js';

const paths = resolveCodexAuthPaths({
  appName: 'g2-scraper',
  homeEnvVar: 'G2_SCRAPER_HOME', // optional override
  // authFile: '/abs/path/codex-auth.json', // takes precedence over env/default
});
```

## Logging in (device-code flow)

From the repository, use the npm script:

```bash
STANDALONE_CODEX_HOME=~/.local-llm-gateway npm run auth:codex
```

Or call the module directly from another app:

```ts
import { loginStandaloneCodex } from 'local-llm-gateway/auth/codex-auth.js';

await loginStandaloneCodex({
  paths,
  printFn: (msg) => process.stdout.write(`${msg}\n`),
});
```

The flow prints a verification URL and short user code. After the user
approves in their browser, the function persists the access/refresh tokens to
`paths.authFile` with `0600` permissions and returns runtime credentials.

## Resolving credentials at request time

```ts
import {
  CodexStandaloneAuthStore,
  resolveStandaloneCodexCredentials,
} from 'local-llm-gateway/auth/codex-auth.js';

const store = new CodexStandaloneAuthStore(paths);
const creds = await resolveStandaloneCodexCredentials(store);
// { provider: 'openai-codex', base_url, api_key, source: 'standalone-...', ... }
```

`resolveStandaloneCodexCredentials` automatically refreshes tokens whose `exp`
claim is within the skew window (default 5 minutes). Refresh runs under a
file lock so concurrent processes don't race on the rotated refresh token.
Pass `forceRefresh: true` to refresh unconditionally.

## Status check

From the repository:

```bash
STANDALONE_CODEX_HOME=~/.local-llm-gateway npm run auth:codex:status
```

Or from code:

```ts
import { getStandaloneCodexAuthStatus } from 'local-llm-gateway/auth/codex-auth.js';

const status = await getStandaloneCodexAuthStatus(paths);
if (!status.configured) {
  // status.errorCode, status.reloginRequired
}
```

## Optional direct completion

For apps that want to bypass the gateway:

```ts
import { completeWithStandaloneCodex } from 'local-llm-gateway/auth/codex-client.js';

const result = await completeWithStandaloneCodex({
  credentials: creds,
  model: 'gpt-5-codex',
  instructions: 'You are concise.',
  inputText: 'Say hello',
  sessionId: 'request-1',
});
```

Most apps should keep using the gateway's `/complete` route. The direct client
is provided for cases where an app already has resolved credentials and wants
to issue a Responses request without a server hop.

## Gateway provider

The gateway exposes this module through the `standalone-codex` provider. Once an
app-owned auth file exists, start the server with:

```bash
PROVIDER=standalone-codex \
STANDALONE_CODEX_HOME=~/.local-llm-gateway \
DEFAULT_MODEL=gpt-5.1-codex-max \
npm run dev
```

or point directly at a specific app-owned auth file:

```bash
PROVIDER=standalone-codex \
STANDALONE_CODEX_AUTH_FILE=~/.local-llm-gateway/codex-auth.json \
npm run dev
```

The provider resolves/refreshes credentials per request, calls the Responses
API with `stream: true` (required by the ChatGPT Codex backend), aggregates the
SSE events internally, maps gateway `responseFormat: 'json'` to JSON-object
mode, and passes `extraBody` through for provider-specific Responses options.
It never reads or writes `~/.codex/auth.json`.

## Security constraints

- The auth file is created with `0600` permissions and rewritten via a
  temp-file + atomic rename.
- The module never logs token values. `printFn` only sees the verification URL
  and user code.
- Refresh runs under a sibling lock file (created with exclusive `wx` open)
  to prevent concurrent processes from reusing the same refresh token.
- OAuth errors that imply a permanent revocation
  (`invalid_grant`, `invalid_token`, `refresh_token_reused`, `invalid_request`)
  surface as `CodexAuthError` with `reloginRequired: true`. Apps should treat
  this as a signal to re-run `loginStandaloneCodex`.

## What this module does NOT do

- It does not write to `~/.codex/auth.json`.
- It does not read or modify any other tool's auth file.
- It does not stream tokens back to gateway clients. The Responses API call
  itself uses SSE (required by the ChatGPT Codex backend) but events are
  aggregated server-side and returned as a single completion.
- It does not embed secrets — the OAuth client_id, redirect URI, base URL, and
  token URL are public defaults that any caller may override.
