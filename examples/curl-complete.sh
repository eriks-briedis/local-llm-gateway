#!/usr/bin/env bash
# Smoke-test POST /complete against a locally running gateway.
set -euo pipefail

URL="${GATEWAY_URL:-http://127.0.0.1:8787/complete}"
TOKEN="${AUTH_TOKEN:-}"

AUTH_HEADER=()
if [[ -n "$TOKEN" ]]; then
  AUTH_HEADER=(-H "Authorization: Bearer $TOKEN")
fi

curl -fsS "$URL" \
  -H 'content-type: application/json' \
  "${AUTH_HEADER[@]}" \
  -d '{"prompt":"Say hello","responseFormat":"text"}'
echo
