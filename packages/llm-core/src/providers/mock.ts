import { LLMError } from '../errors.js';
import type { ToolCall } from '../tools/types.js';
import type { ChatMessage, TokenUsage } from '../types.js';
import { calculateCost } from '../usage/pricing.js';
import type { LLMProvider, ProviderRequest, ProviderResult, ProviderStreamEvent } from './types.js';

export class MockProvider implements LLMProvider {
  readonly id = 'mock' as const;
  readonly configured = true;

  constructor(private readonly delayMs = 0) {}

  async complete(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResult> {
    const started = Date.now();
    const toolCalls = planToolCalls(request);
    const content = toolCalls.length > 0 ? '' : mockContent(request);
    await delay(this.delayMs, signal);
    const usage = estimateUsage(request, content + JSON.stringify(toolCalls));
    const cost = calculateCost(request.model, usage);
    return {
      content,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      usage,
      costUsd: cost.costUsd,
      estimated: false,
      model: request.model,
      latencyMs: Date.now() - started,
    };
  }

  async openStream(request: ProviderRequest, signal: AbortSignal): Promise<AsyncIterable<ProviderStreamEvent>> {
    const toolCalls = planToolCalls(request);
    const content = toolCalls.length > 0 ? '' : mockContent(request);
    const delayMs = this.delayMs;
    const usage = estimateUsage(request, content + JSON.stringify(toolCalls));
    const cost = calculateCost(request.model, usage);

    return (async function* (): AsyncGenerator<ProviderStreamEvent> {
      for (const call of toolCalls) {
        await delay(delayMs, signal);
        yield { type: 'tool_call', call };
      }
      for (const slice of toolCalls.length > 0 ? [] : sliceText(content, 28)) {
        if (signal.aborted) return;
        await delay(delayMs, signal);
        yield { type: 'delta', text: slice };
      }
      yield { type: 'usage', usage, costUsd: cost.costUsd, estimated: false };
      yield { type: 'done', finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop' };
    })();
  }
}

/**
 * Stands in for the model's decision so the tool loop can be exercised without a
 * key. It matches keywords in the user's message against the tools on offer. A
 * live model reads the tool descriptions and decides for itself.
 */
function planToolCalls(request: ProviderRequest): ToolCall[] {
  const last = request.messages.at(-1);
  if (!request.tools || request.tools.length === 0 || request.toolChoice === 'none' || last?.role !== 'user') return [];
  const offered = new Set(request.tools.map((tool) => tool.name));
  const question = last.content;
  const calls: ToolCall[] = [];
  const add = (name: string, args: Record<string, unknown>) => {
    if (offered.has(name)) calls.push({ id: `mock_call_${calls.length + 1}`, name, arguments: args });
  };

  const expression = findExpression(question);
  if (expression) add('calculator', { expression });

  const table = TABLE_KEYWORDS.find(([pattern]) => pattern.test(question))?.[1];
  if (table) {
    const wantsBreakdown = table === 'expenses' && /\b(analy[sz]e|breakdown|break down|by category|total|spend|spending|summar)/i.test(question);
    add(
      'database_search',
      wantsBreakdown
        ? { table, groupBy: 'category', aggregate: { fn: 'sum', column: 'amount' } }
        : table === 'invoices' && /overdue|unpaid|late/i.test(question)
          ? { table, filters: [{ column: 'status', op: 'eq', value: 'overdue' }] }
          : { table, limit: 8 },
    );
  }

  if (/\b(search|research|competitors?|latest|news|look up|find out|on the web)\b/i.test(question)) {
    add('web_search', { query: searchTopic(question), maxResults: 3 });
  }
  return calls;
}

/** The words after "research" or "search for", up to the next clause. */
function searchTopic(question: string): string {
  const clean = question.replace(/\s+/g, ' ').trim();
  const topic =
    /\b(?:search(?: the web)?(?: for)?|research|look up|find out(?: about)?|latest(?: news)? on|news (?:on|about))\s+(.+?)(?:\s+and\s+|[.,?!]|$)/i.exec(
      clean,
    )?.[1];
  return (topic && topic.length >= 2 ? topic : clean).slice(0, 200);
}

const TABLE_KEYWORDS: Array<[RegExp, string]> = [
  [/\b(expenses?|spend|spending|costs?)\b/i, 'expenses'],
  [/\b(invoices?|receivables?|overdue)\b/i, 'invoices'],
  [/\b(customers?|clients?|accounts?)\b/i, 'customers'],
  [/\b(vendors?|suppliers?|subscriptions?|contracts?)\b/i, 'vendors'],
  [/\b(employees?|staff|team|salar(y|ies)|payroll)\b/i, 'employees'],
];

function findExpression(text: string): string | null {
  const normalized = text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\bplus\b/g, '+')
    .replace(/\bminus\b/g, '-')
    .replace(/\b(times|multiplied by)\b/g, '*')
    .replace(/\bdivided by\b/g, '/')
    .replace(/%\s*of\b/g, '% *');
  const candidates = (normalized.match(/[(]?\d[\d\s.+\-*/^()%]*/g) ?? [])
    .map((candidate) => candidate.replace(/[\s.+\-*/^(]+$/, '').trim())
    .filter((candidate) => /[\d)%]\s*[-+*/^]\s*\(?\s*\d/.test(candidate));
  return candidates.sort((left, right) => right.length - left.length)[0] ?? null;
}

function toolAnswer(results: ChatMessage[]): string {
  const lines = results.map((result) => `${result.toolName ?? 'tool'}: ${describeResult(result)}`);
  return [
    results.length === 1 ? 'I called one tool. Its result:' : `I called ${results.length} tools. Their results:`,
    '',
    ...lines,
    '',
    'This reply came from the local mock provider, which picks tools by keyword and repeats what they returned. A live model reads the results and writes the answer.',
  ].join('\n');
}

function describeResult(result: ChatMessage): string {
  if (result.isError) return `failed. ${result.content}`;
  let data: unknown;
  try {
    data = JSON.parse(result.content);
  } catch {
    return result.content.slice(0, 400);
  }
  if (!isRecord(data)) return result.content.slice(0, 400);
  if ('result' in data) return `${String(data.expression)} = ${String(data.result)}`;
  if (Array.isArray(data.results)) {
    if (data.results.length === 0) return 'no results.';
    return data.results
      .filter(isRecord)
      .map((hit) => `\n  - ${String(hit.title)} (${String(hit.url)})`)
      .join('');
  }
  if (Array.isArray(data.rows)) {
    if (data.rows.length === 0) return `no rows in ${String(data.table)}.`;
    return data.rows
      .filter(isRecord)
      .map((row) =>
        'group' in row
          ? `\n  - ${String(row.group)}: ${String(row.value)}`
          : `\n  - ${Object.entries(row).filter(([key]) => key !== 'id').map(([, value]) => String(value)).join(' · ')}`,
      )
      .join('');
  }
  return result.content.slice(0, 400);
}

function mockContent(request: ProviderRequest): string {
  const question = [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  const format = request.responseFormat;
  const lastUser = request.messages.map((message) => message.role).lastIndexOf('user');
  const toolResults = request.messages.slice(lastUser + 1).filter((message) => message.role === 'tool');
  if (toolResults.length > 0 && (!format || format.type === 'text')) return toolAnswer(toolResults);
  if (!format || format.type === 'text') {
    return [
      'Here is a first-pass answer based only on what you wrote.',
      '',
      question,
      '',
      'This reply came from the local mock provider. Add OPENAI_API_KEY or ANTHROPIC_API_KEY to call a live model.',
    ].join('\n');
  }
  if (format.type === 'json_object') {
    return JSON.stringify({ answer: question, source: 'mock' });
  }
  return JSON.stringify(sampleFromSchema(format.schema, question));
}

function sampleFromSchema(schema: Record<string, unknown>, seed: string): unknown {
  if (schema.type === 'object') {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(properties)) {
      result[key] = sampleFromSchema(isRecord(child) ? child : { type: 'string' }, seed);
    }
    return result;
  }
  if (schema.type === 'array') {
    const items = isRecord(schema.items) ? schema.items : { type: 'string' };
    return [sampleFromSchema(items, seed)];
  }
  if (schema.type === 'number' || schema.type === 'integer') return 1;
  if (schema.type === 'boolean') return true;
  const short = seed.replace(/\s+/g, ' ').trim().slice(0, 180);
  return short || 'Not provided.';
}

function estimateUsage(request: ProviderRequest, content: string): TokenUsage {
  const promptChars = request.messages.reduce((sum, message) => sum + message.content.length, 0);
  const promptTokens = Math.max(1, Math.ceil(promptChars / 4));
  const completionTokens = Math.max(1, Math.ceil(content.length / 4));
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    cachedPromptTokens: 0,
    cacheWriteTokens: 0,
  };
}

function sliceText(content: string, size: number): string[] {
  if (!content) return [''];
  const slices: string[] = [];
  for (let index = 0; index < content.length; index += size) {
    slices.push(content.slice(index, index + size));
  }
  return slices;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LLMError('The request was cancelled.', 'CANCELLED', 499, false, 'mock'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
