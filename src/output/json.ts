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
