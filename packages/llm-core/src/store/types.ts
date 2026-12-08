import type {
  Conversation,
  PromptTemplate,
  ProviderId,
  StoredMessage,
  UsageRecord,
  UsageSummary,
} from '../types.js';

export interface NewConversation {
  title: string;
  provider: ProviderId;
  model: string;
  systemPrompt: string;
}

export interface NewMessage {
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  provider?: ProviderId;
  model?: string;
  finishReason?: string | null;
  usage?: StoredMessage['usage'];
  costUsd?: number;
  estimated?: boolean;
  latencyMs?: number;
  toolCalls?: StoredMessage['toolCalls'];
}

export interface ConversationPatch {
  title?: string;
  provider?: ProviderId;
  model?: string;
  systemPrompt?: string;
}

export interface NewUsage {
  conversationId: string;
  messageId: string;
  provider: ProviderId;
  model: string;
  usage: UsageRecord['usage'];
  costUsd: number;
  estimated: boolean;
  latencyMs: number;
}

export interface PlatformStore {
  createConversation(input: NewConversation): Promise<Conversation>;
  getConversation(id: string): Promise<Conversation | null>;
  listConversations(limit: number): Promise<Conversation[]>;
  updateConversation(id: string, patch: ConversationPatch): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  addMessage(input: NewMessage): Promise<StoredMessage>;
  listMessages(conversationId: string): Promise<StoredMessage[]>;
  addUsage(input: NewUsage): Promise<UsageRecord>;
  listUsage(limit: number): Promise<UsageRecord[]>;
  usageSummary(): Promise<UsageSummary>;
  savePrompt(prompt: PromptTemplate): Promise<PromptTemplate>;
  listPrompts(): Promise<PromptTemplate[]>;
  getPrompt(id: string): Promise<PromptTemplate | null>;
}
