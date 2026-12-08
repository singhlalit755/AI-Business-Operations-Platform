import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MemoryPlatformStore } from './memory.js';
import type { PlatformStore } from './types.js';
import type { Conversation, PromptTemplate, StoredMessage, UsageRecord } from '../types.js';

interface StoreData {
  version: 1;
  conversations: Conversation[];
  messages: StoredMessage[];
  usage: UsageRecord[];
  prompts: PromptTemplate[];
}

/**
 * JSON file ledger with a single-writer queue. The repository interface is the
 * seam later weeks will use to move conversations into PostgreSQL.
 */
export class FilePlatformStore extends MemoryPlatformStore implements PlatformStore {
  private chain: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private readonly filePath: string;

  constructor(dataDir: string) {
    super();
    this.filePath = path.join(dataDir, 'store.json');
  }

  override async createConversation(input: Parameters<PlatformStore['createConversation']>[0]) {
    return this.enqueue(() => super.createConversation(input));
  }

  override async getConversation(id: string) {
    return this.enqueue(() => super.getConversation(id));
  }

  override async listConversations(limit: number) {
    return this.enqueue(() => super.listConversations(limit));
  }

  override async updateConversation(id: string, patch: Parameters<PlatformStore['updateConversation']>[1]) {
    return this.enqueue(() => super.updateConversation(id, patch));
  }

  override async deleteConversation(id: string) {
    return this.enqueue(() => super.deleteConversation(id));
  }

  override async addMessage(input: Parameters<PlatformStore['addMessage']>[0]) {
    return this.enqueue(() => super.addMessage(input));
  }

  override async listMessages(conversationId: string) {
    return this.enqueue(() => super.listMessages(conversationId));
  }

  override async addUsage(input: Parameters<PlatformStore['addUsage']>[0]) {
    return this.enqueue(() => super.addUsage(input));
  }

  override async listUsage(limit: number) {
    return this.enqueue(() => super.listUsage(limit));
  }

  override async usageSummary() {
    return this.enqueue(() => super.usageSummary());
  }

  override async savePrompt(prompt: PromptTemplate) {
    return this.enqueue(() => super.savePrompt(prompt));
  }

  override async listPrompts() {
    return this.enqueue(() => super.listPrompts());
  }

  override async getPrompt(id: string) {
    return this.enqueue(() => super.getPrompt(id));
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      await this.hydrate();
      const result = await work();
      await this.persist();
      return result;
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async hydrate(): Promise<void> {
    if (this.loaded) return;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      this.conversations = parsed.conversations ?? [];
      this.messages = parsed.messages ?? [];
      this.usage = parsed.usage ?? [];
      this.prompts = parsed.prompts ?? [];
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    const payload: StoreData = {
      version: 1,
      conversations: this.conversations,
      messages: this.messages,
      usage: this.usage,
      prompts: this.prompts,
    };
    const temporary = `${this.filePath}.tmp`;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(temporary, JSON.stringify(payload, null, 2), 'utf8');
    await rm(this.filePath, { force: true });
    await rename(temporary, this.filePath);
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
