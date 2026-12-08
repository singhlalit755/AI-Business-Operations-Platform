import { describe, expect, it } from 'vitest';
import { DEFAULT_MODELS, DEFAULT_SYSTEM_PROMPT } from '../catalog.js';
import { LLMError } from '../errors.js';
import { PromptRegistry } from '../prompts/registry.js';
import { ProviderRegistry } from '../providers/registry.js';
import type { LLMProvider, ProviderRequest, ProviderResult, ProviderStreamEvent } from '../providers/types.js';
import { MemoryPlatformStore } from '../store/memory.js';
import { emptyUsage } from '../types.js';
import { ChatService } from './service.js';

class ScriptedProvider implements LLMProvider {
  readonly id = 'openai' as const;
  readonly configured = true;
  readonly requests: ProviderRequest[] = [];
  content = 'ack';

  constructor(private failuresBeforeSuccess = 0) {}

  async complete(request: ProviderRequest): Promise<ProviderResult> {
    this.requests.push(request);
    if (this.failuresBeforeSuccess > 0) {
      this.failuresBeforeSuccess -= 1;
      throw new LLMError('overloaded', 'UPSTREAM', 502, true, 'openai');
    }
    const usage = emptyUsage();
    usage.promptTokens = 12;
    usage.completionTokens = 8;
    usage.totalTokens = 20;
    const content =
      request.responseFormat && request.responseFormat.type !== 'text' ? this.content : `ack:${request.messages.at(-1)?.content ?? ''}`;
    return {
      content,
      finishReason: 'stop',
      usage,
      costUsd: 0.000021,
      estimated: false,
      model: request.model,
      latencyMs: 5,
    };
  }

  async openStream(request: ProviderRequest): Promise<AsyncIterable<ProviderStreamEvent>> {
    this.requests.push(request);
    const usage = emptyUsage();
    usage.promptTokens = 3;
    usage.completionTokens = 2;
    usage.totalTokens = 5;
    async function* events(): AsyncGenerator<ProviderStreamEvent> {
      yield { type: 'delta', text: 'Hello' };
      yield { type: 'delta', text: ' there' };
      yield { type: 'usage', usage, costUsd: 0.000004, estimated: false };
      yield { type: 'done', finishReason: 'stop' };
    }
    return events();
  }
}

function createHarness(provider: ScriptedProvider, maxAttempts = 2) {
  const store = new MemoryPlatformStore();
  const prompts = new PromptRegistry(store);
  const chat = new ChatService(new ProviderRegistry([provider]), store, prompts, {
    defaultProvider: 'openai',
    defaultModels: DEFAULT_MODELS,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    timeoutMs: 1000,
    maxAttempts,
    maxTokens: 128,
    maxHistoryMessages: 20,
    baseDelayMs: 0,
  });
  return { chat, store };
}

describe('ChatService', () => {
  it('stores history, retries once, and records usage', async () => {
    const provider = new ScriptedProvider(1);
    const { chat, store } = createHarness(provider);
    const first = await chat.complete({ message: 'List the expense categories.' });
    expect(first.content).toBe('ack:List the expense categories.');
    expect(provider.requests).toHaveLength(2);

    const second = await chat.complete({
      conversationId: first.conversationId,
      message: 'Now compare them.',
    });
    const sent = provider.requests.at(-1);
    expect(sent?.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect((await store.listMessages(second.conversationId)).map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect((await store.usageSummary()).requests).toBe(2);
    expect((await store.usageSummary()).costUsd).toBeCloseTo(0.000042, 8);
  });

  it('streams deltas and persists the assembled reply', async () => {
    const provider = new ScriptedProvider();
    const { chat, store } = createHarness(provider);
    const events: Array<{ type: string; content?: string; conversationId?: string }> = [];
    for await (const event of chat.stream({ message: 'Hello' })) events.push(event);
    expect(events.map((event) => event.type)).toEqual(['start', 'delta', 'delta', 'usage', 'done']);
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    if (done?.type === 'done') expect(done.content).toBe('Hello there');
    const messages = await store.listMessages(events[0]?.conversationId ?? '');
    expect(messages.at(-1)?.content).toBe('Hello there');
  });

  it('returns a structured warning when JSON does not parse and still bills the call', async () => {
    const provider = new ScriptedProvider();
    provider.content = 'not-json';
    const { chat, store } = createHarness(provider);
    const result = await chat.complete({
      message: 'Brief the quarter.',
      responseFormat: { type: 'json_object' },
    });
    expect(result.structuredError).toMatch(/valid JSON/);
    expect((await store.usageSummary()).requests).toBe(1);
  });

  it('does not create a conversation when the prompt is missing variables', async () => {
    const provider = new ScriptedProvider();
    const { chat, store } = createHarness(provider);
    await expect(
      chat.complete({ message: 'Help', promptId: 'assistant.business-analyst', variables: { company: 'Northwind' } }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await store.listConversations(10)).toHaveLength(0);
    expect(provider.requests).toHaveLength(0);
  });

  it('rejects temperature on a reasoning model before calling the provider', async () => {
    const provider = new ScriptedProvider();
    const { chat } = createHarness(provider);
    await expect(
      chat.complete({ message: 'Hello', model: 'gpt-5.4-mini', temperature: 0.2 }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(provider.requests).toHaveLength(0);
  });
});
