import { LLMError } from '../errors.js';
import { createId, nowIso } from '../ids.js';
import { summarizeUsage } from './summary.js';
import type {
  ConversationPatch,
  NewConversation,
  NewMessage,
  NewUsage,
  PlatformStore,
} from './types.js';
import type { Conversation, PromptTemplate, StoredMessage, UsageRecord } from '../types.js';

export class MemoryPlatformStore implements PlatformStore {
  protected conversations: Conversation[] = [];
  protected messages: StoredMessage[] = [];
  protected usage: UsageRecord[] = [];
  protected prompts: PromptTemplate[] = [];

  async createConversation(input: NewConversation): Promise<Conversation> {
    const timestamp = nowIso();
    const conversation: Conversation = {
      id: createId('conv'),
      title: input.title,
      provider: input.provider,
      model: input.model,
      systemPrompt: input.systemPrompt,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.conversations.push(conversation);
    return { ...conversation };
  }

  async getConversation(id: string): Promise<Conversation | null> {
    const found = this.conversations.find((conversation) => conversation.id === id);
    return found ? { ...found } : null;
  }

  async listConversations(limit: number): Promise<Conversation[]> {
    return [...this.conversations]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map((conversation) => ({ ...conversation }));
  }

  async updateConversation(id: string, patch: ConversationPatch): Promise<Conversation> {
    const conversation = this.conversations.find((item) => item.id === id);
    if (!conversation) throw new LLMError('Conversation not found.', 'NOT_FOUND', 404, false);
    if (patch.title !== undefined) conversation.title = patch.title;
    if (patch.provider !== undefined) conversation.provider = patch.provider;
    if (patch.model !== undefined) conversation.model = patch.model;
    if (patch.systemPrompt !== undefined) conversation.systemPrompt = patch.systemPrompt;
    conversation.updatedAt = nowIso();
    return { ...conversation };
  }

  async deleteConversation(id: string): Promise<void> {
    const before = this.conversations.length;
    this.conversations = this.conversations.filter((conversation) => conversation.id !== id);
    if (this.conversations.length === before) {
      throw new LLMError('Conversation not found.', 'NOT_FOUND', 404, false);
    }
    this.messages = this.messages.filter((message) => message.conversationId !== id);
  }

  async addMessage(input: NewMessage): Promise<StoredMessage> {
    this.touch(input.conversationId);
    const message: StoredMessage = {
      id: createId('msg'),
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      createdAt: nowIso(),
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.finishReason !== undefined ? { finishReason: input.finishReason } : {}),
      ...(input.usage !== undefined ? { usage: input.usage } : {}),
      ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
      ...(input.estimated !== undefined ? { estimated: input.estimated } : {}),
      ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
      ...(input.toolCalls !== undefined && input.toolCalls.length > 0 ? { toolCalls: input.toolCalls } : {}),
    };
    this.messages.push(message);
    return { ...message, usage: message.usage ? { ...message.usage } : undefined };
  }

  async listMessages(conversationId: string): Promise<StoredMessage[]> {
    return this.messages
      .filter((message) => message.conversationId === conversationId)
      .map((message) => ({ ...message, usage: message.usage ? { ...message.usage } : undefined }));
  }

  async addUsage(input: NewUsage): Promise<UsageRecord> {
    const record: UsageRecord = {
      id: createId('use'),
      conversationId: input.conversationId,
      messageId: input.messageId,
      provider: input.provider,
      model: input.model,
      usage: { ...input.usage },
      costUsd: input.costUsd,
      estimated: input.estimated,
      latencyMs: input.latencyMs,
      createdAt: nowIso(),
    };
    this.usage.push(record);
    return { ...record, usage: { ...record.usage } };
  }

  async listUsage(limit: number): Promise<UsageRecord[]> {
    return [...this.usage]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((record) => ({ ...record, usage: { ...record.usage } }));
  }

  async usageSummary() {
    return summarizeUsage(this.usage);
  }

  async savePrompt(prompt: PromptTemplate): Promise<PromptTemplate> {
    const index = this.prompts.findIndex((item) => item.id === prompt.id);
    const copy = { ...prompt, variables: [...prompt.variables] };
    if (index === -1) this.prompts.push(copy);
    else this.prompts[index] = copy;
    return { ...copy, variables: [...copy.variables] };
  }

  async listPrompts(): Promise<PromptTemplate[]> {
    return this.prompts.map((prompt) => ({ ...prompt, variables: [...prompt.variables] }));
  }

  async getPrompt(id: string): Promise<PromptTemplate | null> {
    const prompt = this.prompts.find((item) => item.id === id);
    return prompt ? { ...prompt, variables: [...prompt.variables] } : null;
  }

  protected touch(conversationId: string): void {
    const conversation = this.conversations.find((item) => item.id === conversationId);
    if (!conversation) throw new LLMError('Conversation not found.', 'NOT_FOUND', 404, false);
    conversation.updatedAt = nowIso();
  }
}
