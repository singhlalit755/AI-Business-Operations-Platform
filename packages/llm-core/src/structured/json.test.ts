import { describe, expect, it } from 'vitest';
import { interpretStructured, parseModelJson, prepareJsonSchema, safeSchemaName } from './json.js';

describe('structured output helpers', () => {
  it('parses fenced JSON', () => {
    const result = parseModelJson('```json\n{"ok":true}\n```');
    expect(result).toEqual({ ok: true, value: { ok: true } });
  });

  it('reports invalid JSON without throwing', () => {
    const read = interpretStructured('not json', { type: 'json_object' });
    expect(read.structuredError).toMatch(/valid JSON/);
    expect(read.parsed).toBeUndefined();
  });

  it('normalizes strict object schemas and schema names', () => {
    expect(prepareJsonSchema({ type: 'object', properties: {} }, true)).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
    expect(safeSchemaName('Business Brief!')).toBe('Business_Brief');
  });
});
