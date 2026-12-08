import OpenAI from 'openai';
import { modelAcceptsTemperature } from '../catalog.js';
import { LLMError } from '../errors.js';
import { normalizeProviderError } from '../reliability/retry.js';
import { prepareJsonSchema, safeSchemaName } from '../structured/json.js';
import { toToolCall } from '../tools/arguments.js';
import type { ToolCall } from '../tools/types.js';
import type { ChatMessage, ResponseFormat, TokenUsage } from '../types.js';
import type { LLMProvider, ProviderRequest, ProviderResult, ProviderStreamEvent } from './types.js';
import { calculateCost } from '../usage/pricing.js';

interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

interface OpenAIChunk {
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: OpenAIUsage | null;
}

export class OpenAIProvider implements LLMProvider {
  readonly id = 'openai' as const;
  readonly configured: boolean;
  private readonly client: OpenAI | null;

  constructor(apiKey: string | undefined) {
    this.configured = Boolean(apiKey);
    this.client = apiKey ? new OpenAI({ apiKey, maxRetries: 0, timeout: 120_000 }) : null;
  }

  async complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    const started = Date.now();
    const client = this.clientOrThrow();
    try {
      const response = await client.chat.completions.create(this.params(request), { signal });
      const content = response.choices[0]?.message?.content ?? '';
      const toolCalls: ToolCall[] = (response.choices[0]?.message?.tool_calls ?? []).flatMap((call) =>
        call.type === 'function' ? [toToolCall(call.id, call.function.name, call.function.arguments)] : [],
      );
      const usage = mapUsage(response.usage);
      const model = response.model || request.model;
      const cost = calculateCost(model, usage);
      return {
        content,
        finishReason: response.choices[0]?.finish_reason ?? null,
        usage,
        costUsd: cost.costUsd,
        estimated: cost.estimated,
        model,
        latencyMs: Date.now() - started,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      };
    } catch (error) {
      throw normalizeProviderError(error, 'openai');
    }
  }

  async openStream(request: ProviderRequest, signal: AbortSignal): Promise<AsyncIterable<ProviderStreamEvent>> {
    const client = this.clientOrThrow();
    try {
      const stream = await client.chat.completions.create(
        {
          ...this.params(request),
          stream: true,
          stream_options: { include_usage: true },
        } as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        { signal },
      );
      return readStream(stream as AsyncIterable<OpenAIChunk>, request.model);
    } catch (error) {
      throw normalizeProviderError(error, 'openai');
    }
  }

  private clientOrThrow(): OpenAI {
    if (!this.client) {
      throw new LLMError(
        'OpenAI is not configured. Set OPENAI_API_KEY and restart the API.',
        'NOT_CONFIGURED',
        503,
        false,
        'openai',
      );
    }
    return this.client;
  }

  private params(request: ProviderRequest): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming {
    assertTemperature(request);
    const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: request.model,
      messages: request.messages.map(toOpenAIMessage),
      max_completion_tokens: request.maxTokens,
    };
    if (request.tools && request.tools.length > 0) {
      params.tools = request.tools.map((tool) => ({
        type: 'function' as const,
        function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
      }));
      if (request.toolChoice === 'none') params.tool_choice = 'none';
    }
    if (request.temperature !== undefined) params.temperature = request.temperature;
    const responseFormat = toResponseFormat(request.responseFormat);
    if (responseFormat) params.response_format = responseFormat;
    return params;
  }
}

function toOpenAIMessage(message: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content };
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function assertTemperature(request: ProviderRequest): void {
  if (request.temperature === undefined) return;
  if (!modelAcceptsTemperature('openai', request.model)) {
    throw new LLMError(
      `${request.model} does not accept temperature. Omit it, or choose a non-reasoning model such as gpt-4.1-mini.`,
      'INVALID_REQUEST',
      400,
      false,
      'openai',
    );
  }
}

function toResponseFormat(
  format: ResponseFormat | undefined,
): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming['response_format'] | undefined {
  if (!format || format.type === 'text') return undefined;
  if (format.type === 'json_object') return { type: 'json_object' };
  const strict = format.strict !== false;
  return {
    type: 'json_schema',
    json_schema: {
      name: safeSchemaName(format.name),
      strict,
      schema: prepareJsonSchema(format.schema, strict),
    },
  };
}

function mapUsage(usage: OpenAIUsage | null | undefined): TokenUsage {
  const promptTokens = usage?.prompt_tokens ?? 0;
  const completionTokens = usage?.completion_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
    cachedPromptTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: 0,
  };
}

async function* readStream(
  stream: AsyncIterable<OpenAIChunk>,
  fallbackModel: string,
): AsyncGenerator<ProviderStreamEvent> {
  let finish: string | null = null;
  let usage = mapUsage(undefined);
  let sawUsage = false;
  let model = fallbackModel;
  /** Tool calls arrive in fragments keyed by index. The id and name come with the first one. */
  const pending = new Map<number, { id: string; name: string; json: string }>();

  for await (const chunk of stream) {
    if (chunk.model) model = chunk.model;
    const choice = chunk.choices?.[0];
    const text = choice?.delta?.content ?? '';
    if (text) yield { type: 'delta', text };
    for (const part of choice?.delta?.tool_calls ?? []) {
      const index = part.index ?? 0;
      const call = pending.get(index) ?? { id: '', name: '', json: '' };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name += part.function.name;
      if (part.function?.arguments) call.json += part.function.arguments;
      pending.set(index, call);
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (chunk.usage) {
      sawUsage = true;
      usage = mapUsage(chunk.usage);
    }
  }

  for (const [, call] of [...pending].sort(([left], [right]) => left - right)) {
    yield { type: 'tool_call', call: toToolCall(call.id, call.name, call.json) };
  }

  const cost = calculateCost(model, usage);
  yield { type: 'usage', usage, costUsd: cost.costUsd, estimated: cost.estimated || !sawUsage };
  yield { type: 'done', finishReason: finish };
}
