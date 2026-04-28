const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|COOKIE|AUTH)/;

export function redactSecrets(input: unknown): unknown {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) return input.map(redactSecrets);
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_NAME_RE.test(key) && typeof value === 'string' && value.length > 0) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSecrets(value);
      }
    }
    return out;
  }
  return input;
}
