import type { ResponseFormat } from '../types.js';

export interface StructuredRead {
  content: string;
  parsed?: unknown;
  structuredError?: string;
}

export function wantsStructured(format: ResponseFormat | undefined): boolean {
  return format !== undefined && format.type !== 'text';
}

export function withJsonInstruction(system: string, format: ResponseFormat | undefined): string {
  if (!wantsStructured(format)) return system;
  if (system.toLowerCase().includes('json')) return system;
  return `${system}\n\nRespond with valid JSON only.`;
}

export function safeSchemaName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 64) || 'structured_output';
}

export function prepareJsonSchema(schema: Record<string, unknown>, strict: boolean): Record<string, unknown> {
  if (!strict || schema.type !== 'object') return schema;
  if (schema.additionalProperties !== undefined) return schema;
  return { ...schema, additionalProperties: false };
}

export function parseModelJson(content: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = content.trim();
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return { ok: true, value: JSON.parse(unfenced) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid JSON' };
  }
}

export function interpretStructured(content: string, format: ResponseFormat | undefined): StructuredRead {
  if (!wantsStructured(format)) return { content };
  const parsed = parseModelJson(content);
  if (!parsed.ok) {
    return { content, structuredError: `The model did not return valid JSON. ${parsed.error}` };
  }
  return { content, parsed: parsed.value };
}
