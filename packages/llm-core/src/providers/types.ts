import type { ToolCall, ToolDefinition } from '../tools/types.js';
import type { ChatMessage, ProviderId, ResponseFormat, TokenUsage } from '../types.js';

export interface ProviderRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens: number;
  responseFormat?: ResponseFormat;
  tools?: ToolDefinition[];
  /** 'none' keeps the tool definitions in the request and forbids a call. Default 'auto'. */
  toolChoice?: 'auto' | 'none';
}

export interface ProviderResult {
  content: string;
  finishReason: string | null;
  usage: TokenUsage;
  costUsd: number;
  estimated: boolean;
  model: string;
  latencyMs: number;
  toolCalls?: ToolCall[];
}

export type ProviderStreamEvent =
  | { type: 'delta'; text: string }
  /** Emitted once per call, after its arguments have fully arrived. */
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; usage: TokenUsage; costUsd: number; estimated: boolean }
  | { type: 'done'; finishReason: string | null };

export interface LLMProvider {
  readonly id: ProviderId;
  readonly configured: boolean;
  complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult>;
  openStream(request: ProviderRequest, signal: AbortSignal): Promise<AsyncIterable<ProviderStreamEvent>>;
}
