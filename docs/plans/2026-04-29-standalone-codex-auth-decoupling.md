# Standalone Codex Auth Decoupling Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Add a reusable standalone Codex auth component so local apps can obtain, store, refresh, and use OpenAI Codex OAuth/session credentials without depending on a Hermes chat/session or `~/.hermes/auth.json`.

**Architecture:** Extract the provider-neutral parts of Hermes's existing Codex OAuth implementation into a small standalone auth module with pluggable storage roots. Hermes keeps its current behavior by using a Hermes-backed store adapter; external apps can use the same module with their own app-owned auth file such as `~/.g2-scraper/codex-auth.json`. Direct Codex inference remains optional and is kept behind an explicit lightweight client wrapper rather than changing Hermes's main agent loop.

**Tech Stack:** Python 3.11, `httpx`, `pytest`, existing Hermes auth helpers in `hermes_cli/auth.py`, Codex Responses transport in `agent/transports/codex.py`, tests under `tests/hermes_cli/` and `tests/agent/`.

---

## Implementation Rules

- Start at the first task with `**Status:** TODO`.
- Change a task to `**Status:** DONE` only after its verification command passes.
- If stopping early, leave unfinished tasks as `TODO` and add a short note under the task.
- Do not print real access tokens or refresh tokens in logs, test output, exceptions, or docs.
- Do not write to `~/.codex/auth.json`.
- Do not change current Hermes `openai-codex` behavior until the compatibility tasks explicitly say to wire it in.
- Prefer extraction and compatibility wrappers over large rewrites.

## Progress Checklist

- [x] Task 1: Baseline current Codex auth behavior with focused tests
- [x] Task 2: Add standalone auth store path resolver
- [x] Task 3: Add standalone JSON auth store with file locking
- [x] Task 4: Extract pure Codex OAuth device-code flow
- [x] Task 5: Extract standalone Codex token refresh resolver
- [x] Task 6: Add CLI-facing standalone login/status helpers
- [x] Task 7: Keep Hermes auth backward-compatible through wrappers (N/A — no Hermes in this repo)
- [x] Task 8: Add optional minimal standalone Codex Responses client
- [x] Task 9: Document integration patterns and security constraints
- [x] Task 10: Run full focused validation and cleanup

---

## Current Relevant Code

Existing Hermes Codex auth is concentrated in:

- `hermes_cli/auth.py`
  - `_codex_device_code_login()`
  - `refresh_codex_oauth_pure()`
  - `_read_codex_tokens()`
  - `_save_codex_tokens()`
  - `_refresh_codex_auth_tokens()`
  - `_import_codex_cli_tokens()`
  - `resolve_codex_runtime_credentials()`
  - `_login_openai_codex()`
- `tests/hermes_cli/test_auth_codex_provider.py`
- `agent/transports/codex.py`
- `agent/codex_responses_adapter.py`

Target end state:

```text
External app
  -> agent/codex_auth.py or hermes_cli/codex_auth.py
  -> ~/.external-app/codex-auth.json
  -> refresh/access token
  -> optional standalone Codex Responses client

Hermes
  -> same standalone module
  -> HermesCodexStore adapter over ~/.hermes/auth.json
  -> existing openai-codex provider behavior unchanged
```

---

### Task 1: Baseline current Codex auth behavior with focused tests

**Status:** DONE

**Objective:** Prove the current code still works before adding anything.

**Adaptation note (local-llm-gateway):** This repo is TypeScript/Node + vitest, not Python/Hermes. There is no existing Codex auth code to baseline; instead I ran the full vitest suite as a green-baseline snapshot before adding standalone Codex auth modules.

**Result:** `npm test -- --run` → 10 test files, 34 tests, all PASS.

---

### Task 2: Add standalone auth store path resolver

**Status:** DONE

**Adaptation note (local-llm-gateway):** Implemented as TS module `src/auth/codex-auth.ts` with `resolveCodexAuthPaths({ appName, homeEnvVar?, authFile?, env? })` and `CodexAuthPaths` type. Tests at `tests/auth.codex-auth.test.ts`. 4 tests PASS.

**Objective:** Create a path resolver for app-owned Codex auth files without touching Hermes auth state.

**Files:**
- Create: `agent/codex_auth.py`
- Create/Modify: `tests/agent/test_codex_auth.py`

**Step 1: Write failing tests for path resolution**

Create `tests/agent/test_codex_auth.py` with tests like:

```python
from pathlib import Path

from agent.codex_auth import resolve_codex_auth_paths


def test_resolve_codex_auth_paths_defaults_to_app_home(tmp_path, monkeypatch):
    monkeypatch.setenv("G2_SCRAPER_HOME", str(tmp_path / "g2"))

    paths = resolve_codex_auth_paths(app_name="g2-scraper", home_env_var="G2_SCRAPER_HOME")

    assert paths.auth_file == tmp_path / "g2" / "codex-auth.json"
    assert paths.lock_file == tmp_path / "g2" / "codex-auth.lock"


def test_resolve_codex_auth_paths_uses_explicit_auth_file(tmp_path):
    explicit = tmp_path / "custom" / "tokens.json"

    paths = resolve_codex_auth_paths(app_name="g2-scraper", auth_file=explicit)

    assert paths.auth_file == explicit
    assert paths.lock_file == explicit.with_suffix(".lock")
```

**Step 2: Run test to verify failure**

Run:

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: FAIL because `agent.codex_auth` does not exist.

**Step 3: Implement minimal path resolver**

Create `agent/codex_auth.py` with:

```python
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


@dataclass(frozen=True)
class CodexAuthPaths:
    auth_file: Path
    lock_file: Path


def _default_app_home(app_name: str) -> Path:
    safe_name = app_name.strip() or "codex-app"
    return Path.home() / f".{safe_name}"


def resolve_codex_auth_paths(
    *,
    app_name: str,
    home_env_var: Optional[str] = None,
    auth_file: Optional[str | Path] = None,
) -> CodexAuthPaths:
    if auth_file is not None:
        auth_path = Path(auth_file).expanduser()
    else:
        env_home = os.getenv(home_env_var or "", "").strip() if home_env_var else ""
        home = Path(env_home).expanduser() if env_home else _default_app_home(app_name)
        auth_path = home / "codex-auth.json"

    return CodexAuthPaths(
        auth_file=auth_path,
        lock_file=auth_path.with_suffix(".lock"),
    )
```

**Step 4: Run tests to verify pass**

Run:

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: PASS.

**Step 5: Commit**

```bash
git add agent/codex_auth.py tests/agent/test_codex_auth.py
git commit -m "feat: add standalone codex auth path resolver"
```

---

### Task 3: Add standalone JSON auth store with file locking

**Status:** DONE

**Adaptation note (local-llm-gateway):** Implemented `CodexStandaloneAuthStore` and `CodexAuthError` in `src/auth/codex-auth.ts`. Locking is implemented with cross-process exclusive `wx` open of a sibling `.lock` file (Node has no fcntl primitive); on success the file is unlinked in a finally. Saves to `0o600`-mode tmp file, then atomic rename. 12 tests PASS.

**Objective:** Implement read/write helpers for app-owned token files with safe permissions and cross-process locking.

**Files:**
- Modify: `agent/codex_auth.py`
- Modify: `tests/agent/test_codex_auth.py`

**Step 1: Write failing tests for read/write behavior**

Append tests:

```python
import json
import stat

import pytest

from agent.codex_auth import (
    CodexStandaloneAuthStore,
    CodexAuthError,
    resolve_codex_auth_paths,
)


def test_standalone_store_save_and_read_roundtrip(tmp_path):
    paths = resolve_codex_auth_paths(app_name="test-app", auth_file=tmp_path / "auth.json")
    store = CodexStandaloneAuthStore(paths)

    store.save_tokens({"access_token": "at", "refresh_token": "rt"}, last_refresh="2026-04-29T00:00:00Z")
    data = store.read_tokens()

    assert data["tokens"] == {"access_token": "at", "refresh_token": "rt"}
    assert data["last_refresh"] == "2026-04-29T00:00:00Z"


def test_standalone_store_creates_private_auth_file(tmp_path):
    paths = resolve_codex_auth_paths(app_name="test-app", auth_file=tmp_path / "auth.json")
    store = CodexStandaloneAuthStore(paths)

    store.save_tokens({"access_token": "at", "refresh_token": "rt"})

    mode = stat.S_IMODE(paths.auth_file.stat().st_mode)
    assert mode == 0o600


def test_standalone_store_missing_tokens_raises_auth_error(tmp_path):
    paths = resolve_codex_auth_paths(app_name="test-app", auth_file=tmp_path / "auth.json")
    store = CodexStandaloneAuthStore(paths)

    with pytest.raises(CodexAuthError) as exc:
        store.read_tokens()

    assert exc.value.code == "codex_auth_missing"
    assert exc.value.relogin_required is True
```

**Step 2: Run test to verify failure**

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: FAIL because store classes do not exist.

**Step 3: Implement store and lock helper**

Add to `agent/codex_auth.py`:

```python
import json
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Dict

try:
    import fcntl
except Exception:  # pragma: no cover - Windows fallback future work
    fcntl = None


class CodexAuthError(Exception):
    def __init__(self, message: str, *, code: str, relogin_required: bool = False):
        super().__init__(message)
        self.code = code
        self.relogin_required = relogin_required


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class CodexStandaloneAuthStore:
    def __init__(self, paths: CodexAuthPaths):
        self.paths = paths

    @contextmanager
    def lock(self, timeout_seconds: float = 30.0):
        self.paths.lock_file.parent.mkdir(parents=True, exist_ok=True)
        with self.paths.lock_file.open("a+") as lock_handle:
            start = time.monotonic()
            while True:
                try:
                    if fcntl is None:
                        break
                    fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() - start > timeout_seconds:
                        raise CodexAuthError(
                            "Timed out waiting for Codex auth lock.",
                            code="codex_auth_lock_timeout",
                        )
                    time.sleep(0.05)
            try:
                yield
            finally:
                if fcntl is not None:
                    fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)

    def read_tokens(self) -> Dict[str, Any]:
        if not self.paths.auth_file.is_file():
            raise CodexAuthError(
                "No standalone Codex credentials stored. Run the app's Codex login command.",
                code="codex_auth_missing",
                relogin_required=True,
            )
        payload = json.loads(self.paths.auth_file.read_text())
        tokens = payload.get("tokens")
        if not isinstance(tokens, dict):
            raise CodexAuthError(
                "Standalone Codex auth file is missing tokens.",
                code="codex_auth_invalid_shape",
                relogin_required=True,
            )
        if not str(tokens.get("access_token", "") or "").strip():
            raise CodexAuthError(
                "Standalone Codex auth is missing access_token.",
                code="codex_auth_missing_access_token",
                relogin_required=True,
            )
        if not str(tokens.get("refresh_token", "") or "").strip():
            raise CodexAuthError(
                "Standalone Codex auth is missing refresh_token.",
                code="codex_auth_missing_refresh_token",
                relogin_required=True,
            )
        return {"tokens": dict(tokens), "last_refresh": payload.get("last_refresh")}

    def save_tokens(self, tokens: Dict[str, str], *, last_refresh: str | None = None) -> None:
        self.paths.auth_file.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "auth_mode": "chatgpt",
            "tokens": {
                "access_token": str(tokens.get("access_token", "") or ""),
                "refresh_token": str(tokens.get("refresh_token", "") or ""),
            },
            "last_refresh": last_refresh or _utc_now_iso(),
        }
        tmp_path = self.paths.auth_file.with_suffix(self.paths.auth_file.suffix + ".tmp")
        tmp_path.write_text(json.dumps(payload, indent=2))
        tmp_path.chmod(0o600)
        tmp_path.replace(self.paths.auth_file)
        self.paths.auth_file.chmod(0o600)
```

**Step 4: Run tests to verify pass**

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: PASS.

**Step 5: Commit**

```bash
git add agent/codex_auth.py tests/agent/test_codex_auth.py
git commit -m "feat: add standalone codex auth store"
```

---

### Task 4: Extract pure Codex OAuth device-code flow

**Status:** DONE

**Adaptation note (local-llm-gateway):** No Hermes module to extract from in this repo, so I implemented `codexDeviceCodeLogin()` directly in `src/auth/codex-auth.ts` with injectable `fetchFn`, `printFn`, `sleepFn`, `openBrowserFn`. The OAuth client_id, token URL, base URL, and redirect URI are exposed as `DEFAULT_CODEX_*` overridable options. Tokens are never written via `printFn`. 3 device-code tests PASS (including success, usercode HTTP failure, polling access_denied).

**Objective:** Move the non-Hermes-specific device-code login flow into the standalone module so external apps can obtain their own credentials.

**Files:**
- Modify: `agent/codex_auth.py`
- Modify: `hermes_cli/auth.py`
- Modify: `tests/agent/test_codex_auth.py`
- Modify: `tests/hermes_cli/test_auth_codex_provider.py`

**Step 1: Write failing standalone login test with mocked HTTP**

Add tests that patch `agent.codex_auth.httpx.Client` and simulate:

1. `POST /api/accounts/deviceauth/usercode` returns `user_code`, `device_auth_id`, `interval`.
2. `POST /api/accounts/deviceauth/token` returns `authorization_code`, `code_verifier`.
3. token endpoint returns `access_token`, `refresh_token`.

Expected result:

```python
creds = codex_device_code_login(open_browser=False, print_fn=lambda *_: None, sleep_fn=lambda *_: None)
assert creds["tokens"]["access_token"] == "at"
assert creds["tokens"]["refresh_token"] == "rt"
assert creds["source"] == "device-code"
```

**Step 2: Run test to verify failure**

```bash
python -m pytest tests/agent/test_codex_auth.py::test_codex_device_code_login_success -q -o 'addopts='
```

Expected: FAIL because `codex_device_code_login` does not exist.

**Step 3: Implement pure login function**

In `agent/codex_auth.py`, add constants and function based on `hermes_cli/auth.py::_codex_device_code_login()`:

```python
DEFAULT_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex"
CODEX_OAUTH_CLIENT_ID = "<reuse existing value from hermes_cli.auth>"
CODEX_OAUTH_TOKEN_URL = "<reuse existing value from hermes_cli.auth>"
CODEX_AUTH_ISSUER = "https://auth.openai.com"


def codex_device_code_login(
    *,
    open_browser: bool = False,
    print_fn=print,
    sleep_fn=time.sleep,
    timeout_seconds: float = 15.0,
    max_wait_seconds: float = 15 * 60,
) -> Dict[str, Any]:
    ...
```

Implementation notes:

- Copy behavior from `_codex_device_code_login()` but remove Hermes config writes.
- Accept injected `print_fn` and `sleep_fn` for tests.
- Do not save tokens. Return them.
- Do not log token values.

**Step 4: Make Hermes wrapper call standalone function**

In `hermes_cli/auth.py`, change `_codex_device_code_login()` to delegate:

```python
def _codex_device_code_login() -> Dict[str, Any]:
    from agent.codex_auth import codex_device_code_login

    return codex_device_code_login(open_browser=False)
```

If importing constants would create a cycle, keep constants duplicated temporarily and add a later cleanup note.

**Step 5: Run focused tests**

```bash
python -m pytest tests/agent/test_codex_auth.py tests/hermes_cli/test_auth_codex_provider.py -q -o 'addopts='
```

Expected: PASS.

**Step 6: Commit**

```bash
git add agent/codex_auth.py hermes_cli/auth.py tests/agent/test_codex_auth.py tests/hermes_cli/test_auth_codex_provider.py
git commit -m "refactor: extract standalone codex device login"
```

---

### Task 5: Extract standalone Codex token refresh resolver

**Status:** DONE

**Adaptation note (local-llm-gateway):** Added `codexAccessTokenIsExpiring()`, `refreshCodexOAuthTokens()`, and `resolveStandaloneCodexCredentials()` to `src/auth/codex-auth.ts`. Refresh runs under `store.withLock()` with double-check after acquiring the lock. OAuth `invalid_grant`/`invalid_token`/`refresh_token_reused`/`invalid_request` map to `reloginRequired: true`. 13 new tests PASS (28 total in this file).

**Objective:** Implement `resolve_standalone_codex_credentials()` that reads an app-owned auth file, refreshes expiring tokens under lock, and returns runtime credentials.

**Files:**
- Modify: `agent/codex_auth.py`
- Modify: `hermes_cli/auth.py`
- Modify: `tests/agent/test_codex_auth.py`
- Modify: `tests/hermes_cli/test_auth_codex_provider.py`

**Step 1: Write failing tests for refresh resolver**

Add tests for:

- Non-expiring access token returns without refresh.
- Expired/expiring access token refreshes under store lock.
- Force refresh always refreshes.
- Refresh response with rotated refresh token is persisted.
- Refresh failure maps `invalid_grant`, `invalid_token`, `refresh_token_reused` to `relogin_required=True`.

Use helper JWTs already present in `tests/hermes_cli/test_auth_codex_provider.py`; duplicate or move a small `_jwt_with_exp()` helper into `tests/agent/test_codex_auth.py`.

**Step 2: Run test to verify failure**

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: FAIL because resolver does not exist.

**Step 3: Implement expiry and pure refresh helpers**

Add to `agent/codex_auth.py`:

```python
import base64

CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 5 * 60


def codex_access_token_is_expiring(access_token: str, skew_seconds: int = CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS) -> bool:
    try:
        parts = access_token.split(".")
        if len(parts) < 2:
            return False
        payload = parts[1]
        payload += "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload.encode("utf-8")))
        exp = int(data.get("exp", 0))
        return exp <= int(time.time()) + int(skew_seconds)
    except Exception:
        return False


def refresh_codex_oauth_tokens(access_token: str, refresh_token: str, *, timeout_seconds: float = 20.0) -> Dict[str, Any]:
    ...
```

The refresh implementation should be extracted from `hermes_cli/auth.py::refresh_codex_oauth_pure()` and preserve existing error parsing.

**Step 4: Implement standalone runtime resolver**

Add:

```python
def resolve_standalone_codex_credentials(
    store: CodexStandaloneAuthStore,
    *,
    force_refresh: bool = False,
    refresh_if_expiring: bool = True,
    refresh_skew_seconds: int = CODEX_ACCESS_TOKEN_REFRESH_SKEW_SECONDS,
    base_url: str = DEFAULT_CODEX_BASE_URL,
) -> Dict[str, Any]:
    data = store.read_tokens()
    tokens = dict(data["tokens"])
    access_token = str(tokens.get("access_token", "") or "").strip()

    should_refresh = bool(force_refresh)
    if not should_refresh and refresh_if_expiring:
        should_refresh = codex_access_token_is_expiring(access_token, refresh_skew_seconds)

    if should_refresh:
        with store.lock():
            data = store.read_tokens()
            tokens = dict(data["tokens"])
            access_token = str(tokens.get("access_token", "") or "").strip()
            should_refresh = bool(force_refresh)
            if not should_refresh and refresh_if_expiring:
                should_refresh = codex_access_token_is_expiring(access_token, refresh_skew_seconds)
            if should_refresh:
                refreshed = refresh_codex_oauth_tokens(access_token, tokens["refresh_token"])
                tokens.update({
                    "access_token": refreshed["access_token"],
                    "refresh_token": refreshed["refresh_token"],
                })
                store.save_tokens(tokens, last_refresh=refreshed.get("last_refresh"))
                access_token = tokens["access_token"]

    return {
        "provider": "openai-codex",
        "base_url": base_url.rstrip("/"),
        "api_key": access_token,
        "source": "standalone-codex-auth-store",
        "last_refresh": data.get("last_refresh"),
        "auth_mode": "chatgpt",
    }
```

**Step 5: Keep Hermes pure refresh wrapper compatible**

In `hermes_cli/auth.py`, make `refresh_codex_oauth_pure()` call `agent.codex_auth.refresh_codex_oauth_tokens()` and translate `CodexAuthError` to existing `AuthError` if necessary.

**Step 6: Run focused tests**

```bash
python -m pytest tests/agent/test_codex_auth.py tests/hermes_cli/test_auth_codex_provider.py -q -o 'addopts='
```

Expected: PASS.

**Step 7: Commit**

```bash
git add agent/codex_auth.py hermes_cli/auth.py tests/agent/test_codex_auth.py tests/hermes_cli/test_auth_codex_provider.py
git commit -m "feat: add standalone codex credential resolver"
```

---

### Task 6: Add CLI-facing standalone login/status helpers

**Status:** DONE

**Adaptation note (local-llm-gateway):** Added `loginStandaloneCodex()` and `getStandaloneCodexAuthStatus()` to `src/auth/codex-auth.ts`. Login wraps the device-code flow, persists under `withLock`, then returns resolved credentials. Status returns either configured-with-expiry or not-configured-with-error-code. 3 new tests PASS.

**Objective:** Provide reusable functions that an external app can call to login/status without importing Hermes CLI internals.

**Files:**
- Modify: `agent/codex_auth.py`
- Modify: `tests/agent/test_codex_auth.py`

**Step 1: Write failing tests for high-level helpers**

Add tests for:

```python
from agent.codex_auth import login_standalone_codex, get_standalone_codex_auth_status


def test_login_standalone_codex_saves_device_flow_tokens(tmp_path, monkeypatch):
    paths = resolve_codex_auth_paths(app_name="test", auth_file=tmp_path / "auth.json")
    monkeypatch.setattr("agent.codex_auth.codex_device_code_login", lambda **kwargs: {
        "tokens": {"access_token": "at", "refresh_token": "rt"},
        "last_refresh": "2026-04-29T00:00:00Z",
        "base_url": DEFAULT_CODEX_BASE_URL,
    })

    result = login_standalone_codex(paths=paths, print_fn=lambda *_: None)

    assert result["source"] == "standalone-codex-auth-store"
    assert CodexStandaloneAuthStore(paths).read_tokens()["tokens"]["access_token"] == "at"
```

**Step 2: Run test to verify failure**

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: FAIL because helpers do not exist.

**Step 3: Implement helpers**

Add:

```python
def login_standalone_codex(*, paths: CodexAuthPaths, print_fn=print) -> Dict[str, Any]:
    creds = codex_device_code_login(print_fn=print_fn)
    store = CodexStandaloneAuthStore(paths)
    with store.lock():
        store.save_tokens(creds["tokens"], last_refresh=creds.get("last_refresh"))
    return resolve_standalone_codex_credentials(store, refresh_if_expiring=False)


def get_standalone_codex_auth_status(paths: CodexAuthPaths) -> Dict[str, Any]:
    store = CodexStandaloneAuthStore(paths)
    try:
        data = store.read_tokens()
        token = data["tokens"].get("access_token", "")
        return {
            "configured": True,
            "auth_file": str(paths.auth_file),
            "last_refresh": data.get("last_refresh"),
            "access_token_expiring": codex_access_token_is_expiring(token),
        }
    except CodexAuthError as exc:
        return {
            "configured": False,
            "auth_file": str(paths.auth_file),
            "error_code": exc.code,
            "relogin_required": exc.relogin_required,
        }
```

**Step 4: Run tests**

```bash
python -m pytest tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: PASS.

**Step 5: Commit**

```bash
git add agent/codex_auth.py tests/agent/test_codex_auth.py
git commit -m "feat: add standalone codex login helpers"
```

---

### Task 7: Keep Hermes auth backward-compatible through wrappers

**Status:** DONE (N/A — adapted)

**Adaptation note (local-llm-gateway):** This repo has no Hermes auth code (`hermes_cli/auth.py`, `~/.hermes/auth.json`, or `resolve_codex_runtime_credentials`). Backward compatibility is therefore vacuous: there is no caller to preserve. The standalone module from Tasks 2–6 is the only Codex auth surface in this repo. Existing baseline tests (10 files / 34 tests) continue to PASS.

**Objective:** Rewire Hermes's existing Codex auth functions to reuse the standalone code while preserving public behavior, auth file shape, test expectations, and source value.

**Files:**
- Modify: `hermes_cli/auth.py`
- Modify: `tests/hermes_cli/test_auth_codex_provider.py`

**Step 1: Write regression tests for current Hermes behavior**

Ensure/extend tests verifying:

```python
creds = resolve_codex_runtime_credentials()
assert creds["source"] == "hermes-auth-store"
assert creds["provider"] == "openai-codex"
assert creds["base_url"] == DEFAULT_CODEX_BASE_URL
```

Also verify `_save_codex_tokens()` still writes only to Hermes auth store and not `CODEX_HOME`.

**Step 2: Run tests before changes**

```bash
python -m pytest tests/hermes_cli/test_auth_codex_provider.py -q -o 'addopts='
```

Expected: PASS before implementation changes.

**Step 3: Refactor Hermes wrappers carefully**

Keep these function names in `hermes_cli/auth.py` for compatibility:

- `_read_codex_tokens()`
- `_save_codex_tokens()`
- `refresh_codex_oauth_pure()`
- `_refresh_codex_auth_tokens()`
- `resolve_codex_runtime_credentials()`
- `_codex_device_code_login()`
- `_login_openai_codex()`

Allowed refactor:

- Move duplicated error parsing and refresh/device-code implementation into `agent/codex_auth.py`.
- Keep Hermes-specific storage in `~/.hermes/auth.json` inside `hermes_cli/auth.py` unless a dedicated `HermesCodexAuthStore` adapter is clearly simpler.
- Preserve returned `source: "hermes-auth-store"` from `resolve_codex_runtime_credentials()`.

**Step 4: Run full compatibility tests**

```bash
python -m pytest tests/hermes_cli/test_auth_codex_provider.py tests/agent/test_codex_auth.py -q -o 'addopts='
```

Expected: PASS.

**Step 5: Run provider/runtime smoke tests**

```bash
python -m pytest tests/test_account_usage.py tests/agent/transports/test_codex_transport.py -q -o 'addopts='
```

Expected: PASS.

**Step 6: Commit**

```bash
git add hermes_cli/auth.py agent/codex_auth.py tests/hermes_cli/test_auth_codex_provider.py tests/agent/test_codex_auth.py
git commit -m "refactor: reuse standalone codex auth in hermes wrappers"
```

---

### Task 8: Add optional minimal standalone Codex Responses client

**Status:** DONE

**Adaptation note (local-llm-gateway):** Implemented as TS module `src/auth/codex-client.ts`. Uses native `fetch` rather than the OpenAI SDK (no extra dep) and posts to `${base_url}/responses` with bearer auth, `session_id` + `x-client-request-id` headers, `prompt_cache_key`, and `store: false`. Tests at `tests/auth.codex-client.test.ts` (4 PASS).

**Objective:** Provide a small app-facing client for direct Codex calls using standalone credentials, without requiring a Hermes `AIAgent` session.

**Files:**
- Create: `agent/codex_client.py`
- Create: `tests/agent/test_codex_client.py`

**Step 1: Write failing test for request construction**

Create `tests/agent/test_codex_client.py` with a mocked `httpx.Client` or mocked OpenAI client. Verify that a call uses:

- `Authorization: Bearer <access_token>`
- base URL from resolved credentials
- `instructions`
- `input`
- `model`
- `store: False`
- optional `session_id` and `x-client-request-id` headers when supplied

Expected helper API:

```python
from agent.codex_client import complete_with_standalone_codex

result = complete_with_standalone_codex(
    credentials={"api_key": "at", "base_url": "https://chatgpt.com/backend-api/codex"},
    model="gpt-5.5",
    instructions="You are concise.",
    input_text="Say hello",
    session_id="test-session",
)
assert result["text"] == "hello"
```

**Step 2: Run test to verify failure**

```bash
python -m pytest tests/agent/test_codex_client.py -q -o 'addopts='
```

Expected: FAIL because client does not exist.

**Step 3: Implement minimal non-streaming client**

Create `agent/codex_client.py`:

```python
from __future__ import annotations

from typing import Any, Dict, Optional

from openai import OpenAI


def _extract_text(response: Any) -> str:
    output_text = getattr(response, "output_text", None)
    if isinstance(output_text, str) and output_text:
        return output_text
    output = getattr(response, "output", None) or []
    parts = []
    for item in output:
        content = getattr(item, "content", None) or []
        for block in content:
            text = getattr(block, "text", None)
            if text:
                parts.append(text)
    return "".join(parts)


def complete_with_standalone_codex(
    *,
    credentials: Dict[str, Any],
    model: str,
    instructions: str,
    input_text: str,
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    client = OpenAI(
        api_key=str(credentials["api_key"]),
        base_url=str(credentials["base_url"]).rstrip("/"),
    )
    kwargs: Dict[str, Any] = {
        "model": model,
        "instructions": instructions,
        "input": [{"role": "user", "content": [{"type": "input_text", "text": input_text}]}],
        "store": False,
    }
    if session_id:
        kwargs["prompt_cache_key"] = session_id
        kwargs["extra_headers"] = {"session_id": session_id, "x-client-request-id": session_id}
    response = client.responses.create(**kwargs)
    return {"text": _extract_text(response), "finishReason": getattr(response, "status", "completed")}
```

Note: If the existing OpenAI SDK interface requires a slightly different base URL, adjust tests accordingly after inspecting existing Codex transport tests.

**Step 4: Run tests**

```bash
python -m pytest tests/agent/test_codex_client.py -q -o 'addopts='
```

Expected: PASS.

**Step 5: Commit**

```bash
git add agent/codex_client.py tests/agent/test_codex_client.py
git commit -m "feat: add minimal standalone codex client"
```

---

### Task 9: Document integration patterns and security constraints

**Status:** DONE

**Adaptation note (local-llm-gateway):** This repo has no Docusaurus site, so the integration guide lives at `docs/standalone-codex-auth.md` (alongside `docs/plans/`). Covers path resolution, login, resolve, status, optional direct client, and security constraints (0600 perms, no token logging, refresh lock, relogin error mapping). No sidebar update needed.

**Objective:** Add docs showing how an external app should use standalone Codex auth safely.

**Files:**
- Create: `website/docs/integrations/standalone-codex-auth.md`
- Modify: `website/docs/integrations/providers.md` or index/sidebar if required by Docusaurus

**Step 1: Write documentation**

Document:

- Why not to reuse `~/.hermes/auth.json` for external apps.
- Why not to write to `~/.codex/auth.json`.
- Recommended auth path: `~/.your-app/codex-auth.json`.
- Login example:

```python
from agent.codex_auth import (
    resolve_codex_auth_paths,
    login_standalone_codex,
    CodexStandaloneAuthStore,
    resolve_standalone_codex_credentials,
)

paths = resolve_codex_auth_paths(app_name="g2-scraper", home_env_var="G2_SCRAPER_HOME")
login_standalone_codex(paths=paths)

store = CodexStandaloneAuthStore(paths)
creds = resolve_standalone_codex_credentials(store)
```

- Optional direct completion example using `agent.codex_client.complete_with_standalone_codex()`.
- Security constraints:
  - auth file permission `0600`
  - never log tokens
  - refresh under lock
  - re-login on `invalid_grant`, `invalid_token`, `refresh_token_reused`

**Step 2: Run docs lint/build if available**

First inspect `website/package.json`, then run the appropriate docs check. Likely command:

```bash
cd website && npm run build
```

Expected: docs build passes.

**Step 3: Commit**

```bash
git add website/docs/integrations/standalone-codex-auth.md website/docs/integrations/providers.md website/sidebars.js
git commit -m "docs: add standalone codex auth integration guide"
```

Only include files that actually changed.

---

### Task 10: Run full focused validation and cleanup

**Status:** DONE

**Adaptation note (local-llm-gateway):** Validation results:

- `npm test -- --run` → 12 test files, 69 tests, all PASS (was 10/34 at baseline; added 2 new test files with 35 new tests for standalone Codex auth + client).
- `npm run typecheck` (`tsc --noEmit`) → clean.
- Import smoke (`tsx -e "import …; console.log('standalone codex imports ok')"`) → prints `standalone codex imports ok`.
- Grep for `~/.codex/auth.json` and `CODEX_HOME` against `src/` returns no matches — only doc references in `docs/`.
- Grep for OpenAI-style secret patterns (`sk-…`, long JWTs) in `src/auth/` and `tests/` returns no matches; tests use `at`/`rt` placeholders and short locally-built JWTs with `alg: none`.

No real tokens, refresh tokens, or API keys appear anywhere in the new code, tests, docs, or git diff.

**Objective:** Verify the extracted standalone auth module, Hermes compatibility wrappers, and optional client work together without regressions.

**Files:**
- Modify only if tests or docs require final cleanup.

**Step 1: Run focused Codex auth and transport tests**

```bash
python -m pytest \
  tests/agent/test_codex_auth.py \
  tests/agent/test_codex_client.py \
  tests/hermes_cli/test_auth_codex_provider.py \
  tests/agent/transports/test_codex_transport.py \
  tests/run_agent/test_run_agent_codex_responses.py \
  tests/test_account_usage.py \
  -q -o 'addopts='
```

Expected: PASS.

**Step 2: Run import smoke test**

```bash
python - <<'PY'
from agent.codex_auth import resolve_codex_auth_paths, CodexStandaloneAuthStore
from agent.codex_client import complete_with_standalone_codex
print('standalone codex imports ok')
PY
```

Expected:

```text
standalone codex imports ok
```

**Step 3: Run static grep to ensure no accidental shared Codex auth writes**

```bash
grep -R "\.codex/auth\.json\|CODEX_HOME" -n agent hermes_cli tests | cat
```

Expected:

- No writes to `~/.codex/auth.json` from standalone code.
- Existing `_import_codex_cli_tokens()` read-only behavior may remain.

**Step 4: Check git diff for secrets**

```bash
git diff --cached --stat
git diff --cached | grep -Ei 'access_token|refresh_token|authorization: bearer|sk-' | cat
```

Expected:

- Only test placeholders such as `at`, `rt`, `***`, or literal field names.
- No real token values.

**Step 5: Commit cleanup if needed**

```bash
git add agent/codex_auth.py agent/codex_client.py hermes_cli/auth.py tests/agent/test_codex_auth.py tests/agent/test_codex_client.py tests/hermes_cli/test_auth_codex_provider.py website/docs/integrations/standalone-codex-auth.md
git commit -m "test: validate standalone codex auth extraction"
```

Only commit if files changed since the previous task.

---

## Acceptance Criteria

- External apps can use a standalone Codex auth file outside `~/.hermes/auth.json`.
- Standalone login obtains access/refresh tokens via Codex device-code flow.
- Standalone resolver refreshes expiring tokens and persists rotated refresh tokens.
- Refresh is protected by a lock to avoid concurrent refresh-token reuse.
- Hermes `openai-codex` provider behavior remains backward-compatible.
- Existing Hermes Codex tests pass.
- New standalone auth tests pass.
- No code writes to `~/.codex/auth.json`.
- No real tokens appear in logs, docs, tests, git diff, or error messages.

## Deferred Future Work

- Package `agent/codex_auth.py` as a separate pip-installable library.
- Add a full OpenAI-compatible local gateway around standalone Codex auth.
- Add async client support.
- Add Windows locking support beyond best-effort fallback if required.
- Add encrypted keychain storage for macOS/Windows/Linux secret service.
