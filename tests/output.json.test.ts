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
