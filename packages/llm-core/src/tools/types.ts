/** The part of a tool the model sees. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Set when the model's argument text was not a JSON object. */
  argumentsError?: string;
}

export type ToolStatus = 'ok' | 'error' | 'invalid' | 'denied' | 'timeout' | 'limit';

export interface ToolOutcome {
  status: ToolStatus;
  /** Text handed back to the model. */
  content: string;
  /** One line for the transcript. */
  summary: string;
  durationMs: number;
}

/** One user turn's view of the tools: what the model may call, and how to run a call. */
export interface ToolSession {
  readonly definitions: ToolDefinition[];
  execute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome>;
}

/**
 * The seam between the chat loop and whatever runs tools. `@aibop/tools-core`
 * implements it in process. A remote tool service can implement it over HTTP.
 */
export interface ToolRuntime {
  open(context: { conversationId: string; turnId: string; allow?: string[] }): ToolSession;
}

/** A finished call as stored on the assistant message. */
export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: ToolStatus;
  summary: string;
  /** What the model saw, cut for storage. */
  content: string;
  durationMs: number;
  /** Which model round asked for it, starting at 1. */
  step: number;
}
