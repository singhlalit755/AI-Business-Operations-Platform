import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FilePlatformStore } from './file.js';
import { MemoryPlatformStore } from './memory.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('platform store', () => {
  it('keeps conversation messages and usage in memory', async () => {
    const store = new MemoryPlatformStore();
    const conversation = await store.createConversation({
      title: 'Expenses',
      provider: 'mock',
      model: 'mock-business-assistant',
      systemPrompt: 'Be precise.',
    });
    const message = await store.addMessage({
      conversationId: conversation.id,
      role: 'user',
      content: 'Summarize expenses',
    });
    await store.addUsage({
      conversationId: conversation.id,
      messageId: message.id,
      provider: 'mock',
      model: 'mock-business-assistant',
      usage: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cachedPromptTokens: 0,
        cacheWriteTokens: 0,
      },
      costUsd: 0.000003,
      estimated: false,
      latencyMs: 12,
    });

    expect(await store.listMessages(conversation.id)).toHaveLength(1);
    expect((await store.usageSummary()).requests).toBe(1);
    await store.deleteConversation(conversation.id);
    expect(await store.listMessages(conversation.id)).toHaveLength(0);
    expect((await store.usageSummary()).requests).toBe(1);
  });

  it('reloads the file ledger in a new instance', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aibop-store-'));
    directories.push(directory);
    const first = new FilePlatformStore(directory);
    const conversation = await first.createConversation({
      title: 'Competitors',
      provider: 'openai',
      model: 'gpt-5.4-mini',
      systemPrompt: 'Be precise.',
    });

    const second = new FilePlatformStore(directory);
    const loaded = await second.getConversation(conversation.id);
    expect(loaded?.title).toBe('Competitors');
  });
});
