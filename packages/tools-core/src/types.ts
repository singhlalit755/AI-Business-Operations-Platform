/**
 * What a tool is allowed to touch. The service grants a set of scopes at start-up.
 * A request can narrow that set by naming tools, and can never widen it.
 */
export type ToolScope = 'compute' | 'data:read' | 'data:sensitive' | 'network';

export const TOOL_SCOPES: readonly ToolScope[] = ['compute', 'data:read', 'data:sensitive', 'network'];

export type ToolStatus = 'ok' | 'error' | 'invalid' | 'denied' | 'timeout' | 'limit';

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

export interface ToolOutcome {
  status: ToolStatus;
  /** Text handed back to the model. */
  content: string;
  /** One line for the transcript and the log. */
  summary: string;
  durationMs: number;
}

export interface ToolContext {
  signal: AbortSignal;
  scopes: ReadonlySet<ToolScope>;
  conversationId: string;
}

export interface ToolResult {
  content: string;
  summary: string;
}

export interface ToolSpec extends ToolDefinition {
  scope: ToolScope;
  run(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

/** A failure the model should read and can act on, such as a bad column name. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export interface ToolLimits {
  /** Tool calls allowed in one user turn, across all model rounds. */
  maxCallsPerTurn: number;
  /** Wall-clock budget for one call. */
  timeoutMs: number;
  /** Result text beyond this is cut before the model sees it. */
  maxResultChars: number;
}

export interface ToolInfo extends ToolDefinition {
  scope: ToolScope;
  permitted: boolean;
}
