#!/usr/bin/env node
// Minimal Node client for POST /complete on a locally running gateway.
const url = process.env.GATEWAY_URL || 'http://127.0.0.1:8787/complete';
const token = process.env.AUTH_TOKEN || '';

async function main() {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      prompt: process.argv[2] || 'Say hello',
      responseFormat: 'text',
    }),
  });
  const body = await res.json();
  if (!res.ok) {
    console.error(`error ${res.status}: ${JSON.stringify(body)}`);
    process.exit(1);
  }
  console.log(body.text);
}

main().catch(err => {
  console.error(err.message || String(err));
  process.exit(1);
});
