import { randomUUID } from 'node:crypto';
import type { ToolLogStore } from './log.js';
import { validateArguments } from './schema.js';
import {
  ToolError,
  type ToolCall,
  type ToolDefinition,
  type ToolInfo,
  type ToolLimits,
  type ToolOutcome,
  type ToolScope,
  type ToolSpec,
  type ToolStatus,
} from './types.js';

export interface ToolRuntimeOptions {
  tools: ToolSpec[];
  /** Scopes the service operator allows. */
  granted: ToolScope[];
  limits: ToolLimits;
  log: ToolLogStore;
}

export interface TurnContext {
  conversationId: string;
  turnId: string;
  /** Tool names the caller wants available. Omit for every permitted tool. */
  allow?: string[];
}

export class ToolRuntime {
  readonly limits: ToolLimits;
  readonly log: ToolLogStore;
  private readonly tools: Map<string, ToolSpec>;
  private readonly granted: ReadonlySet<ToolScope>;

  constructor(options: ToolRuntimeOptions) {
    this.tools = new Map(options.tools.map((tool) => [tool.name, tool]));
    this.granted = new Set(options.granted);
    this.limits = options.limits;
    this.log = options.log;
  }

  grantedScopes(): ToolScope[] {
    return [...this.granted];
  }

  list(): ToolInfo[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      scope: tool.scope,
      permitted: this.granted.has(tool.scope),
    }));
  }

  open(context: TurnContext): ToolSession {
    return new ToolSession(this.tools, this.granted, this.limits, this.log, context);
  }
}

/** One user turn. Counts calls so a loop cannot run past the limit. */
export class ToolSession {
  readonly definitions: ToolDefinition[];
  private calls = 0;
  private readonly allowed: ReadonlySet<string> | null;

  constructor(
    private readonly tools: Map<string, ToolSpec>,
    private readonly granted: ReadonlySet<ToolScope>,
    private readonly limits: ToolLimits,
    private readonly log: ToolLogStore,
    private readonly context: TurnContext,
  ) {
    this.allowed = context.allow ? new Set(context.allow) : null;
    this.definitions = [...tools.values()]
      .filter((tool) => this.permits(tool))
      .map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));
  }

  async execute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome> {
    const started = Date.now();
    this.calls += 1;
    const tool = this.tools.get(call.name);
    const verdict = await this.decide(call, tool, signal);

    const full = verdict.content;
    // Refusals are short messages written here. Only a tool's own output can run long.
    const truncated = verdict.status === 'ok' && full.length > this.limits.maxResultChars;
    const content = truncated
      ? `${full.slice(0, this.limits.maxResultChars)}\n[Result cut at ${this.limits.maxResultChars} characters. Narrow the request to see the rest.]`
      : full;
    const outcome: ToolOutcome = {
      status: verdict.status,
      content,
      summary: verdict.summary,
      durationMs: Date.now() - started,
    };

    await this.log
      .append({
        id: `tool_${randomUUID()}`,
        conversationId: this.context.conversationId,
        turnId: this.context.turnId,
        callId: call.id,
        tool: call.name,
        ...(tool ? { scope: tool.scope } : {}),
        arguments: call.arguments,
        status: outcome.status,
        summary: outcome.summary,
        durationMs: outcome.durationMs,
        resultChars: full.length,
        truncated,
        ...(verdict.error ? { error: verdict.error } : {}),
        createdAt: new Date().toISOString(),
      })
      .catch(() => undefined); // A full disk must not fail the user's turn.

    return outcome;
  }

  private permits(tool: ToolSpec): boolean {
    return this.granted.has(tool.scope) && (this.allowed === null || this.allowed.has(tool.name));
  }

  private async decide(call: ToolCall, tool: ToolSpec | undefined, signal?: AbortSignal): Promise<Verdict> {
    if (this.calls > this.limits.maxCallsPerTurn) {
      return refuse('limit', `Not run: this turn already used its ${this.limits.maxCallsPerTurn} tool calls. Answer with what you have.`);
    }
    if (!tool) {
      const names = this.definitions.map((definition) => definition.name).join(', ') || 'none';
      return refuse('error', `There is no tool named "${call.name}". Available tools: ${names}.`);
    }
    if (!this.granted.has(tool.scope)) {
      return refuse('denied', `Not run: "${tool.name}" needs the ${tool.scope} permission, which this service has not granted.`);
    }
    if (this.allowed !== null && !this.allowed.has(tool.name)) {
      return refuse('denied', `Not run: "${tool.name}" is switched off for this request.`);
    }
    if (call.argumentsError) {
      return refuse('invalid', `The arguments were not a JSON object. ${call.argumentsError}`);
    }
    const problems = validateArguments(tool.inputSchema, call.arguments);
    if (problems.length > 0) {
      return refuse('invalid', `The arguments do not match the schema. ${problems.join(' ')}`);
    }
    return this.run(tool, call, signal);
  }

  private async run(tool: ToolSpec, call: ToolCall, signal?: AbortSignal): Promise<Verdict> {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve('timeout');
      }, this.limits.timeoutMs);
    });

    try {
      const work = tool.run(call.arguments, {
        signal: controller.signal,
        scopes: this.granted,
        conversationId: this.context.conversationId,
      });
      // The loser of the race may still reject after the abort. That rejection is expected.
      work.catch(() => undefined);
      const result = await Promise.race([work, timeout]);
      if (result === 'timeout') {
        return refuse('timeout', `"${tool.name}" did not finish within ${this.limits.timeoutMs} ms.`);
      }
      return { status: 'ok', content: result.content, summary: result.summary };
    } catch (error) {
      if (error instanceof ToolError) return refuse('error', error.message);
      const detail = error instanceof Error ? error.message : 'unknown error';
      return { ...refuse('error', `"${tool.name}" failed. Try again or answer without it.`), error: detail };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }
}

interface Verdict {
  status: ToolStatus;
  content: string;
  summary: string;
  error?: string;
}

function refuse(status: Exclude<ToolStatus, 'ok'>, message: string): Verdict {
  return { status, content: message, summary: message };
}
