import type { ToolCall } from './types.js';

/** Providers stream tool arguments as text. A model can stop early or emit a non-object. */
export function toToolCall(id: string, name: string, rawArguments: string): ToolCall {
  const raw = rawArguments.trim();
  if (!raw) return { id, name, arguments: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { id, name, arguments: {}, argumentsError: 'Expected a JSON object.' };
    }
    return { id, name, arguments: parsed as Record<string, unknown> };
  } catch (error) {
    return { id, name, arguments: {}, argumentsError: error instanceof Error ? error.message : 'Invalid JSON.' };
  }
}
