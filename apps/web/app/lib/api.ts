export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export type ProviderId = 'openai' | 'anthropic' | 'mock';

export interface ModelInfo {
  provider: ProviderId;
  id: string;
  label: string;
  description: string;
  temperature: boolean;
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface Catalog {
  defaultProvider: ProviderId;
  defaultModels: Record<ProviderId, string>;
  providers: Array<{ id: ProviderId; configured: boolean }>;
  models: ModelInfo[];
}

export interface Conversation {
  id: string;
  title: string;
  provider: ProviderId;
  model: string;
  systemPrompt: string;
  createdAt: string;
  updatedAt: string;
}

export type ToolStatus = 'ok' | 'error' | 'invalid' | 'denied' | 'timeout' | 'limit';

export interface ToolInfo {
  name: string;
  description: string;
  scope: string;
  permitted: boolean;
}

export interface ToolCatalog {
  tools: ToolInfo[];
  granted: string[];
  limits: { maxCallsPerTurn: number; timeoutMs: number; maxResultChars: number; maxSteps: number } | null;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: ToolStatus;
  summary: string;
  content: string;
  durationMs: number;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  costUsd?: number;
  usage?: { totalTokens: number };
  toolCalls?: ToolCallRecord[];
}

export interface UsageSummary {
  requests: number;
  totalTokens: number;
  costUsd: number;
}

export interface ChatStreamEvent {
  type: 'start' | 'delta' | 'tool_call' | 'tool_result' | 'usage' | 'done' | 'error';
  /** tool_call and tool_result */
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  status?: ToolStatus;
  summary?: string;
  durationMs?: number;
  /** done */
  toolCalls?: ToolCallRecord[];
  conversationId?: string;
  text?: string;
  content?: string;
  message?: string;
  code?: string;
  costUsd?: number;
  structuredError?: string;
  usage?: { totalTokens: number };
}

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as { error?: { message?: string } }) : {};
  if (!response.ok) {
    throw new ApiError(data.error?.message ?? `Request failed (${response.status}).`);
  }
  return data as T;
}

export async function readSse(
  response: Response,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  if (!response.ok || !response.body) {
    const text = await response.text();
    let message = `Request failed (${response.status}).`;
    try {
      const data = JSON.parse(text) as { error?: { message?: string } };
      if (data.error?.message) message = data.error.message;
    } catch {
      if (text) message = text;
    }
    throw new ApiError(message);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      onEvent(JSON.parse(data) as ChatStreamEvent);
    }
  }
}
