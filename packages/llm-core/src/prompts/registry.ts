import { LLMError } from '../errors.js';
import { BUILTIN_PROMPTS } from './builtins.js';
import { renderTemplate, templateVariables } from './template.js';
import type { PlatformStore } from '../store/types.js';
import type { PromptTemplate } from '../types.js';

export interface SavePromptInput {
  id: string;
  name: string;
  description: string;
  template: string;
}

const ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

export class PromptRegistry {
  constructor(private readonly store: PlatformStore) {}

  async list(): Promise<PromptTemplate[]> {
    const custom = await this.store.listPrompts();
    const builtinIds = new Set(BUILTIN_PROMPTS.map((prompt) => prompt.id));
    return [...BUILTIN_PROMPTS, ...custom.filter((prompt) => !builtinIds.has(prompt.id))];
  }

  async get(id: string): Promise<PromptTemplate | null> {
    const builtin = BUILTIN_PROMPTS.find((prompt) => prompt.id === id);
    if (builtin) return builtin;
    return this.store.getPrompt(id);
  }

  async require(id: string): Promise<PromptTemplate> {
    const prompt = await this.get(id);
    if (!prompt) throw new LLMError(`Unknown prompt "${id}".`, 'NOT_FOUND', 404, false);
    return prompt;
  }

  async save(input: SavePromptInput): Promise<PromptTemplate> {
    if (!ID_PATTERN.test(input.id)) {
      throw new LLMError(
        'Prompt ids use lowercase letters, numbers, and the separators . _ -.',
        'INVALID_REQUEST',
        400,
        false,
      );
    }
    if (BUILTIN_PROMPTS.some((prompt) => prompt.id === input.id)) {
      throw new LLMError(`Prompt "${input.id}" is built in and cannot be replaced.`, 'INVALID_REQUEST', 400, false);
    }
    const prompt: PromptTemplate = {
      id: input.id,
      name: input.name.trim(),
      description: input.description.trim(),
      version: '1',
      template: input.template,
      variables: templateVariables(input.template),
      builtin: false,
    };
    if (!prompt.name || !prompt.template.trim()) {
      throw new LLMError('A prompt needs a name and a template.', 'INVALID_REQUEST', 400, false);
    }
    return this.store.savePrompt(prompt);
  }

  async render(id: string, variables: Record<string, string>): Promise<string> {
    const prompt = await this.require(id);
    return renderTemplate(prompt.template, variables);
  }
}
