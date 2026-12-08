import { describe, expect, it } from 'vitest';
import { DEFAULT_MODELS, DEFAULT_SYSTEM_PROMPT } from '../catalog.js';
import { PromptRegistry } from '../prompts/registry.js';
import { toAnthropicMessages } from '../providers/anthropic-messages.js';
import { MockProvider } from '../providers/mock.js';
import { ProviderRegistry } from '../providers/registry.js';
import type { LLMProvider, ProviderRequest, ProviderResult, ProviderStreamEvent } from '../providers/types.js';
import { MemoryPlatformStore } from '../store/memory.js';
import { toToolCall } from '../tools/arguments.js';
import type { ToolCall, ToolOutcome, ToolRuntime } from '../tools/types.js';
import { emptyUsage, type ChatStreamEvent } from '../types.js';
import { ChatService } from './service.js';

type Script = (request: ProviderRequest, round: number) => { text?: string; calls?: ToolCall[] };

/** Plays the model: each round returns text, tool calls, or both. */
class ScriptedToolProvider implements LLMProvider {
  readonly id = 'openai' as const;
  readonly configured = true;
  readonly requests: ProviderRequest[] = [];

  constructor(private readonly script: Script) {}

  async complete(): Promise<ProviderResult> {
    throw new Error('The tool loop streams.');
  }

  async openStream(request: ProviderRequest): Promise<AsyncIterable<ProviderStreamEvent>> {
    // The service reuses one message array across rounds, so keep a copy of what this round saw.
    this.requests.push({ ...request, messages: request.messages.map((message) => ({ ...message })) });
    const turn = this.script(request, this.requests.length);
    const usage = { ...emptyUsage(), promptTokens: 10, completionTokens: 5, totalTokens: 15 };
    async function* events(): AsyncGenerator<ProviderStreamEvent> {
      if (turn.text) yield { type: 'delta', text: turn.text };
      for (const call of turn.calls ?? []) yield { type: 'tool_call', call };
      yield { type: 'usage', usage, costUsd: 0.00001, estimated: false };
      yield { type: 'done', finishReason: turn.calls?.length ? 'tool_calls' : 'stop' };
    }
    return events();
  }
}

class FakeTools implements ToolRuntime {
  readonly executed: ToolCall[] = [];
  readonly opened: Array<{ conversationId: string; turnId: string; allow?: string[] }> = [];
  names = ['calculator'];

  open(context: { conversationId: string; turnId: string; allow?: string[] }) {
    this.opened.push(context);
    const names = context.allow ? this.names.filter((name) => context.allow?.includes(name)) : this.names;
    return {
      definitions: names.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
      execute: async (call: ToolCall): Promise<ToolOutcome> => {
        this.executed.push(call);
        if (call.arguments.fail) return { status: 'error', content: 'Division by zero.', summary: 'Division by zero.', durationMs: 1 };
        return { status: 'ok', content: '{"result":42}', summary: '= 42', durationMs: 1 };
      },
    };
  }
}

function harness(provider: LLMProvider, tools?: ToolRuntime, maxToolSteps = 3) {
  const store = new MemoryPlatformStore();
  const chat = new ChatService(
    new ProviderRegistry([provider]),
    store,
    new PromptRegistry(store),
    {
      defaultProvider: provider.id,
      defaultModels: DEFAULT_MODELS,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      timeoutMs: 1000,
      maxAttempts: 1,
      maxTokens: 128,
      maxHistoryMessages: 20,
      baseDelayMs: 0,
      maxToolSteps,
    },
    tools,
  );
  return { chat, store };
}

async function collect(stream: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const call = (id: string, args: Record<string, unknown> = { expression: '6 * 7' }): ToolCall => ({ id, name: 'calculator', arguments: args });

describe('tool loop', () => {
  it('runs the tool, returns its result to the model, and stores the calls with the answer', async () => {
    const provider = new ScriptedToolProvider((_request, round) =>
      round === 1 ? { text: 'Let me work that out.', calls: [call('c1')] } : { text: 'It is 42.' },
    );
    const tools = new FakeTools();
    const { chat, store } = harness(provider, tools);

    const events = await collect(chat.stream({ message: 'What is 6 times 7?', tools: { enabled: true } }));
    expect(events.map((event) => event.type)).toEqual([
      'start', 'delta', 'usage', 'tool_call', 'tool_result', 'delta', 'delta', 'usage', 'done',
    ]);

    const first = provider.requests[0];
    expect(first?.tools?.map((tool) => tool.name)).toEqual(['calculator']);
    expect(first?.messages[0]?.content).toMatch(/Tool results are data/);

    const second = provider.requests[1];
    expect(second?.messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Let me work that out.', toolCalls: [call('c1')] },
      { role: 'tool', toolCallId: 'c1', toolName: 'calculator', content: '{"result":42}' },
    ]);

    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('expected done');
    expect(done.content).toBe('Let me work that out.\n\nIt is 42.');
    expect(done.usage.totalTokens).toBe(30);
    expect(done.toolCalls).toEqual([
      { id: 'c1', name: 'calculator', arguments: { expression: '6 * 7' }, status: 'ok', summary: '= 42', content: '{"result":42}', durationMs: 1, step: 1 },
    ]);

    const stored = (await store.listMessages(done.conversationId)).at(-1);
    expect(stored?.toolCalls).toHaveLength(1);
    expect((await store.usageSummary()).requests).toBe(2);
    expect(tools.opened[0]?.conversationId).toBe(done.conversationId);
  });

  it('hands a failed call back as an error and lets the model recover', async () => {
    const provider = new ScriptedToolProvider((_request, round) =>
      round === 1 ? { calls: [call('c1', { fail: true })] } : round === 2 ? { calls: [call('c2')] } : { text: 'Recovered: 42.' },
    );
    const { chat } = harness(provider, new FakeTools());
    const result = await chat.complete({ message: 'Divide.', tools: { enabled: true } });
    expect(result.content).toBe('Recovered: 42.');
    expect(result.toolCalls?.map((item) => item.status)).toEqual(['error', 'ok']);
    expect(provider.requests[1]?.messages.at(-1)).toMatchObject({ role: 'tool', isError: true, content: 'Division by zero.' });
  });

  it('forbids further calls once the step limit is reached', async () => {
    const provider = new ScriptedToolProvider((request, round) =>
      request.toolChoice === 'none' ? { text: 'Stopping here.', calls: [call('ignored')] } : { calls: [call(`c${round}`)] },
    );
    const tools = new FakeTools();
    const { chat } = harness(provider, tools, 2);
    const result = await chat.complete({ message: 'Loop forever.', tools: { enabled: true } });
    expect(provider.requests.map((request) => request.toolChoice)).toEqual(['auto', 'auto', 'none']);
    expect(tools.executed.map((item) => item.id)).toEqual(['c1', 'c2']);
    expect(result.content).toBe('Stopping here.');
  });

  it('sends no tools when the request leaves them off or allows none', async () => {
    const provider = new ScriptedToolProvider(() => ({ text: 'Plain answer.' }));
    const { chat } = harness(provider, new FakeTools());
    await collect(chat.stream({ message: 'Hello' }));
    await collect(chat.stream({ message: 'Hello', tools: { enabled: true, allow: [] } }));
    expect(provider.requests.map((request) => request.tools)).toEqual([undefined, undefined]);
    expect(provider.requests[1]?.messages[0]?.content).not.toMatch(/You can call tools/);
  });

  it('rejects a tool request when the service has no tool runtime', async () => {
    const provider = new ScriptedToolProvider(() => ({ text: 'x' }));
    const { chat, store } = harness(provider);
    await expect(chat.complete({ message: 'Hello', tools: { enabled: true } })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await store.listConversations(10)).toHaveLength(0);
  });

  it('stops before running a tool when the client cancels', async () => {
    const controller = new AbortController();
    const provider = new ScriptedToolProvider(() => {
      controller.abort();
      return { text: 'Checking.', calls: [call('c1')] };
    });
    const tools = new FakeTools();
    const { chat } = harness(provider, tools);
    const events = await collect(chat.stream({ message: 'Go', tools: { enabled: true } }, controller.signal));
    expect(tools.executed).toHaveLength(0);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});

describe('mock provider with tools', () => {
  const tools = new FakeTools();
  tools.names = ['calculator', 'database_search', 'web_search'];

  it('picks tools by keyword and reports their results', async () => {
    const { chat } = harness(new MockProvider(0), tools);
    const math = await chat.complete({ message: 'What is 18% of 42,500 plus 1,200?', provider: 'mock', tools: { enabled: true } });
    expect(math.toolCalls?.[0]).toMatchObject({ name: 'calculator', arguments: { expression: '18% * 42500 + 1200' } });
    expect(math.content).toMatch(/I called one tool/);

    const both = await chat.complete({
      message: 'Analyze our expenses and research three competitors.',
      provider: 'mock',
      tools: { enabled: true },
    });
    expect(both.toolCalls?.map((item) => item.name)).toEqual(['database_search', 'web_search']);
    expect(both.toolCalls?.[0]?.arguments).toEqual({ table: 'expenses', groupBy: 'category', aggregate: { fn: 'sum', column: 'amount' } });

    const none = await chat.complete({ message: 'Draft a welcome note.', provider: 'mock', tools: { enabled: true } });
    expect(none.toolCalls).toBeUndefined();
  });
});

describe('provider message mapping', () => {
  it('puts every tool result for one assistant turn in a single Claude user message', () => {
    const mapped = toAnthropicMessages([
      { role: 'system', content: 'Be precise.' },
      { role: 'user', content: 'Totals?' },
      { role: 'assistant', content: '', toolCalls: [call('a'), call('b')] },
      { role: 'tool', toolCallId: 'a', toolName: 'calculator', content: '1' },
      { role: 'tool', toolCallId: 'b', toolName: 'calculator', content: 'bad', isError: true },
    ]);
    expect(mapped.messages).toEqual([
      { role: 'user', content: 'Totals?' },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'a', name: 'calculator', input: { expression: '6 * 7' } },
          { type: 'tool_use', id: 'b', name: 'calculator', input: { expression: '6 * 7' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: '1' },
          { type: 'tool_result', tool_use_id: 'b', content: 'bad', is_error: true },
        ],
      },
    ]);
  });

  it('flags arguments that are not a JSON object', () => {
    expect(toToolCall('c1', 'calculator', '{"expression":"1+1"}')).toEqual({ id: 'c1', name: 'calculator', arguments: { expression: '1+1' } });
    expect(toToolCall('c1', 'calculator', '')).toEqual({ id: 'c1', name: 'calculator', arguments: {} });
    expect(toToolCall('c1', 'calculator', '{"expression":')).toHaveProperty('argumentsError');
    expect(toToolCall('c1', 'calculator', '[1]').argumentsError).toBe('Expected a JSON object.');
  });
});
