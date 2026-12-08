import Anthropic from '@anthropic-ai/sdk';
import { LLMError } from '../errors.js';
import { normalizeProviderError } from '../reliability/retry.js';
import { prepareJsonSchema } from '../structured/json.js';
import { toToolCall } from '../tools/arguments.js';
import type { ToolCall } from '../tools/types.js';
import type { TokenUsage } from '../types.js';
import { calculateCost } from '../usage/pricing.js';
import { toAnthropicMessages } from './anthropic-messages.js';
import type { LLMProvider, ProviderRequest, ProviderResult, ProviderStreamEvent } from './types.js';

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

interface AnthropicStreamEvent {
  type: string;
  index?: number;
  message?: { usage?: AnthropicUsage; model?: string };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string | null };
  usage?: AnthropicUsage;
}

interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic' as const;
  readonly configured: boolean;
  private readonly client: Anthropic | null;

  constructor(apiKey: string | undefined) {
    this.configured = Boolean(apiKey);
    this.client = apiKey ? new Anthropic({ apiKey, maxRetries: 0, timeout: 120_000 }) : null;
  }

  async complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    const started = Date.now();
    const client = this.clientOrThrow();
    try {
      const response = await client.messages.create(this.params(request), { signal });
      const blocks = response.content as AnthropicContentBlock[];
      const content = textFrom(blocks);
      const toolCalls = toolCallsFrom(blocks);
      const usage = mapUsage(response.usage);
      const model = response.model || request.model;
      const cost = calculateCost(model, usage);
      return {
        content,
        finishReason: response.stop_reason ?? null,
        usage,
        costUsd: cost.costUsd,
        estimated: cost.estimated,
        model,
        latencyMs: Date.now() - started,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      };
    } catch (error) {
      throw normalizeProviderError(error, 'anthropic');
    }
  }

  async openStream(request: ProviderRequest, signal: AbortSignal): Promise<AsyncIterable<ProviderStreamEvent>> {
    const client = this.clientOrThrow();
    try {
      const stream = await client.messages.create(
        { ...this.params(request), stream: true } as Anthropic.MessageCreateParamsStreaming,
        { signal },
      );
      return readStream(stream as AsyncIterable<AnthropicStreamEvent>, request.model);
    } catch (error) {
      throw normalizeProviderError(error, 'anthropic');
    }
  }

  private clientOrThrow(): Anthropic {
    if (!this.client) {
      throw new LLMError(
        'Claude is not configured. Set ANTHROPIC_API_KEY and restart the API.',
        'NOT_CONFIGURED',
        503,
        false,
        'anthropic',
      );
    }
    return this.client;
  }

  private params(request: ProviderRequest): Anthropic.MessageCreateParamsNonStreaming {
    if (request.temperature !== undefined && request.temperature > 1) {
      throw new LLMError(
        'Anthropic temperature must be between 0 and 1.',
        'INVALID_REQUEST',
        400,
        false,
        'anthropic',
      );
    }

    const dialog = toAnthropicMessages(request.messages);
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: request.model,
      max_tokens: request.maxTokens,
      messages: dialog.messages as Anthropic.MessageParam[],
    };
    if (dialog.system) params.system = dialog.system;
    if (request.tools && request.tools.length > 0) {
      params.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
      }));
      if (request.toolChoice === 'none') params.tool_choice = { type: 'none' };
    }
    if (request.temperature !== undefined) params.temperature = request.temperature;
    if (request.responseFormat?.type === 'json_schema') {
      const strict = request.responseFormat.strict !== false;
      return {
        ...params,
        output_config: {
          format: {
            type: 'json_schema',
            schema: prepareJsonSchema(request.responseFormat.schema, strict),
          },
        },
      } as Anthropic.MessageCreateParamsNonStreaming;
    }
    return params;
  }
}

function toolCallsFrom(blocks: AnthropicContentBlock[]): ToolCall[] {
  return blocks
    .filter((block) => block.type === 'tool_use' && block.id && block.name)
    .map((block) => ({
      id: block.id ?? '',
      name: block.name ?? '',
      arguments: isRecord(block.input) ? block.input : {},
    }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textFrom(blocks: AnthropicContentBlock[]): string {
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text ?? '')
    .join('');
}

/**
 * Anthropic reports fresh input, cache reads, and cache writes as separate counters.
 * promptTokens is their sum so the ledger shows the full prompt.
 */
function mapUsage(usage: AnthropicUsage | undefined): TokenUsage {
  const fresh = usage?.input_tokens ?? 0;
  const cachedPromptTokens = usage?.cache_read_input_tokens ?? 0;
  const cacheWriteTokens = usage?.cache_creation_input_tokens ?? 0;
  const promptTokens = fresh + cachedPromptTokens + cacheWriteTokens;
  const completionTokens = usage?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    cachedPromptTokens,
    cacheWriteTokens,
  };
}

async function* readStream(
  stream: AsyncIterable<AnthropicStreamEvent>,
  fallbackModel: string,
): AsyncGenerator<ProviderStreamEvent> {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedPromptTokens = 0;
  let cacheWriteTokens = 0;
  let finish: string | null = null;
  let model = fallbackModel;
  /** Tool calls in flight, keyed by content block index. Arguments arrive as JSON fragments. */
  const pending = new Map<number, { id: string; name: string; json: string }>();

  for await (const event of stream) {
    if (event.type === 'message_start') {
      inputTokens = event.message?.usage?.input_tokens ?? 0;
      cachedPromptTokens = event.message?.usage?.cache_read_input_tokens ?? 0;
      cacheWriteTokens = event.message?.usage?.cache_creation_input_tokens ?? 0;
      if (event.message?.model) model = event.message.model;
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
      yield { type: 'delta', text: event.delta.text };
    } else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
      pending.set(event.index ?? 0, { id: event.content_block.id ?? '', name: event.content_block.name ?? '', json: '' });
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
      const call = pending.get(event.index ?? 0);
      if (call) call.json += event.delta.partial_json ?? '';
    } else if (event.type === 'content_block_stop') {
      const call = pending.get(event.index ?? 0);
      if (call) {
        pending.delete(event.index ?? 0);
        yield { type: 'tool_call', call: toToolCall(call.id, call.name, call.json) };
      }
    } else if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) finish = event.delta.stop_reason;
      if (event.usage?.output_tokens !== undefined) outputTokens = event.usage.output_tokens;
    }
  }

  const usage = mapUsage({
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_input_tokens: cachedPromptTokens,
    cache_creation_input_tokens: cacheWriteTokens,
  });
  const cost = calculateCost(model, usage);
  yield { type: 'usage', usage, costUsd: cost.costUsd, estimated: cost.estimated };
  yield { type: 'done', finishReason: finish };
}
