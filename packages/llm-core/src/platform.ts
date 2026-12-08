import { DEFAULT_MODELS, DEFAULT_SYSTEM_PROMPT } from './catalog.js';
import { ChatService, type ChatServiceOptions } from './chat/service.js';
import { PromptRegistry } from './prompts/registry.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { MockProvider } from './providers/mock.js';
import { OpenAIProvider } from './providers/openai.js';
import { ProviderRegistry } from './providers/registry.js';
import { FilePlatformStore } from './store/file.js';
import { MemoryPlatformStore } from './store/memory.js';
import type { PlatformStore } from './store/types.js';
import type { ToolRuntime } from './tools/types.js';
import type { ProviderId } from './types.js';

export interface PlatformOptions extends ChatServiceOptions {
  openaiApiKey?: string;
  anthropicApiKey?: string;
  store: PlatformStore | { kind: 'memory' } | { kind: 'file'; dataDir: string };
  mockDelayMs?: number;
  /** Omit to run a chat-only platform. */
  toolRuntime?: ToolRuntime;
}

export interface Platform {
  chat: ChatService;
  store: PlatformStore;
  prompts: PromptRegistry;
  providers: ProviderRegistry;
}

export function createPlatform(options: PlatformOptions): Platform {
  const store = resolveStore(options.store);
  const prompts = new PromptRegistry(store);
  const providers = new ProviderRegistry([
    new OpenAIProvider(options.openaiApiKey),
    new AnthropicProvider(options.anthropicApiKey),
    new MockProvider(options.mockDelayMs ?? 0),
  ]);
  const chat = new ChatService(providers, store, prompts, {
    defaultProvider: options.defaultProvider,
    defaultModels: options.defaultModels,
    systemPrompt: options.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    timeoutMs: options.timeoutMs,
    maxAttempts: options.maxAttempts,
    maxTokens: options.maxTokens,
    maxHistoryMessages: options.maxHistoryMessages,
    ...(options.baseDelayMs !== undefined ? { baseDelayMs: options.baseDelayMs } : {}),
    ...(options.maxToolSteps !== undefined ? { maxToolSteps: options.maxToolSteps } : {}),
  }, options.toolRuntime);
  return { chat, store, prompts, providers };
}

export function resolveDefaultProvider(input: {
  requested?: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
}): ProviderId {
  if (input.requested === 'openai' || input.requested === 'anthropic' || input.requested === 'mock') {
    return input.requested;
  }
  if (input.openaiApiKey) return 'openai';
  if (input.anthropicApiKey) return 'anthropic';
  return 'mock';
}

export function defaultModelMap(overrides?: { openai?: string; anthropic?: string }): ChatServiceOptions['defaultModels'] {
  return {
    ...DEFAULT_MODELS,
    ...(overrides?.openai ? { openai: overrides.openai } : {}),
    ...(overrides?.anthropic ? { anthropic: overrides.anthropic } : {}),
  };
}

function resolveStore(store: PlatformOptions['store']): PlatformStore {
  if ('kind' in store) {
    if (store.kind === 'memory') return new MemoryPlatformStore();
    return new FilePlatformStore(store.dataDir);
  }
  return store;
}
