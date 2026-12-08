import type { ToolCall, ToolCallRecord, ToolStatus } from './tools/types.js';

export type ProviderId = 'openai' | 'anthropic' | 'mock';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** On an assistant message: the tools the model asked for in that round. */
  toolCalls?: ToolCall[];
  /** On a tool message: which call this result answers. */
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens: number;
  cacheWriteTokens: number;
}

export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      name: string;
      schema: Record<string, unknown>;
      strict?: boolean;
    };

export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
  /** Applied when prompt tokens exceed the threshold. Haiku 5.5 uses this. */
  longContext?: {
    thresholdTokens: number;
    inputPerMillion: number;
    outputPerMillion: number;
    cachedInputPerMillion?: number;
  };
}

export interface ModelCatalogEntry {
  provider: ProviderId;
  id: string;
  label: string;
  description: string;
  /** When false, the provider omits temperature. Reasoning models reject it. */
  temperature: boolean;
  price: ModelPrice;
}

export interface PromptTemplate {
  id: string;
  name: string;
  description: string;
  version: string;
  template: string;
  variables: string[];
  responseFormat?: ResponseFormat;
  builtin: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  provider: ProviderId;
  model: string;
  systemPrompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  provider?: ProviderId;
  model?: string;
  finishReason?: string | null;
  usage?: TokenUsage;
  costUsd?: number;
  estimated?: boolean;
  latencyMs?: number;
  toolCalls?: ToolCallRecord[];
}

export interface UsageRecord {
  id: string;
  conversationId: string;
  messageId: string;
  provider: ProviderId;
  model: string;
  usage: TokenUsage;
  costUsd: number;
  estimated: boolean;
  latencyMs: number;
  createdAt: string;
}

export interface UsageSummary {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  byModel: Array<{
    provider: ProviderId;
    model: string;
    requests: number;
    totalTokens: number;
    costUsd: number;
  }>;
}

export interface ChatInput {
  conversationId?: string;
  message: string;
  provider?: ProviderId;
  model?: string;
  promptId?: string;
  variables?: Record<string, string | number | boolean>;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: ResponseFormat;
  /** Let the model call tools this turn. `allow` narrows the set by name. */
  tools?: { enabled: boolean; allow?: string[] };
}

export interface ChatResult {
  conversationId: string;
  userMessageId: string;
  messageId: string;
  provider: ProviderId;
  model: string;
  content: string;
  parsed?: unknown;
  structuredError?: string;
  finishReason: string | null;
  usage: TokenUsage;
  costUsd: number;
  estimated: boolean;
  latencyMs: number;
  toolCalls?: ToolCallRecord[];
}

export type ChatStreamEvent =
  | {
      type: 'start';
      conversationId: string;
      userMessageId: string;
      provider: ProviderId;
      model: string;
    }
  | { type: 'delta'; text: string }
  | { type: 'tool_call'; id: string; name: string; arguments: Record<string, unknown>; step: number }
  | { type: 'tool_result'; id: string; name: string; status: ToolStatus; summary: string; content: string; durationMs: number }
  /** Running total for the turn. A turn that uses tools makes several model calls. */
  | { type: 'usage'; usage: TokenUsage; costUsd: number; estimated: boolean }
  | {
      type: 'done';
      conversationId: string;
      messageId: string;
      provider: ProviderId;
      model: string;
      finishReason: string | null;
      latencyMs: number;
      usage: TokenUsage;
      costUsd: number;
      estimated: boolean;
      content: string;
      parsed?: unknown;
      structuredError?: string;
      toolCalls?: ToolCallRecord[];
    }
  | { type: 'error'; code: string; message: string; retryable: boolean };

export function emptyUsage(): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    cacheWriteTokens: 0,
  };
}
