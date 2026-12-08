import { LLMError } from '../errors.js';

const TOKEN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

export function templateVariables(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(TOKEN)) {
    const name = match[1];
    if (name) names.add(name);
  }
  return [...names];
}

export function renderTemplate(template: string, variables: Record<string, string>): string {
  const required = templateVariables(template);
  const missing = required.filter((name) => variables[name] === undefined);
  if (missing.length > 0) {
    throw new LLMError(
      `Missing prompt variables: ${missing.join(', ')}.`,
      'INVALID_REQUEST',
      400,
      false,
    );
  }

  return template.replace(TOKEN, (_match, name: string) => variables[name] ?? '');
}
