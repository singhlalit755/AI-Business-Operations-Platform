import {
  DEFAULT_SYSTEM_PROMPT,
  defaultModelMap,
  resolveDefaultProvider,
  type ProviderId,
} from '@aibop/llm-core';
import { TOOL_SCOPES, type ToolLimits, type ToolScope } from '@aibop/tools-core';

export interface ApiConfig {
  port: number;
  apiKey?: string;
  corsOrigins: string[];
  openaiApiKey?: string;
  anthropicApiKey?: string;
  dataDir: string;
  store: 'memory' | 'file';
  defaultProvider: ProviderId;
  defaultModels: ReturnType<typeof defaultModelMap>;
  timeoutMs: number;
  maxAttempts: number;
  maxTokens: number;
  maxHistoryMessages: number;
  systemPrompt: string;
  mockDelayMs: number;
  tools: {
    /** Scopes the operator grants. A request can switch tools off and can never add a scope. */
    granted: ToolScope[];
    /** Model rounds per turn that may ask for tools. */
    maxSteps: number;
    limits: ToolLimits;
    tavilyApiKey?: string;
  };
}

const DEFAULT_TOOL_SCOPES: ToolScope[] = ['compute', 'data:read', 'network'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const openaiApiKey = blankToUndefined(env.OPENAI_API_KEY);
  const anthropicApiKey = blankToUndefined(env.ANTHROPIC_API_KEY);
  const store = env.STORE === 'memory' ? 'memory' : 'file';
  return {
    port: numberEnv(env.PORT, 4000),
    ...(blankToUndefined(env.API_KEY) ? { apiKey: blankToUndefined(env.API_KEY) } : {}),
    corsOrigins: (env.CORS_ORIGIN ?? 'http://localhost:3000,http://127.0.0.1:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    ...(openaiApiKey ? { openaiApiKey } : {}),
    ...(anthropicApiKey ? { anthropicApiKey } : {}),
    dataDir: env.DATA_DIR?.trim() || './data',
    store,
    defaultProvider: resolveDefaultProvider({
      ...(env.DEFAULT_PROVIDER ? { requested: env.DEFAULT_PROVIDER } : {}),
      ...(openaiApiKey ? { openaiApiKey } : {}),
      ...(anthropicApiKey ? { anthropicApiKey } : {}),
    }),
    defaultModels: defaultModelMap({
      ...(blankToUndefined(env.DEFAULT_OPENAI_MODEL) ? { openai: blankToUndefined(env.DEFAULT_OPENAI_MODEL) } : {}),
      ...(blankToUndefined(env.DEFAULT_ANTHROPIC_MODEL)
        ? { anthropic: blankToUndefined(env.DEFAULT_ANTHROPIC_MODEL) }
        : {}),
    }),
    timeoutMs: numberEnv(env.LLM_TIMEOUT_MS, 60_000),
    maxAttempts: numberEnv(env.LLM_MAX_ATTEMPTS, 3),
    maxTokens: numberEnv(env.LLM_MAX_TOKENS, 4096),
    maxHistoryMessages: numberEnv(env.LLM_MAX_HISTORY_MESSAGES, 40),
    systemPrompt: env.SYSTEM_PROMPT?.trim() || DEFAULT_SYSTEM_PROMPT,
    mockDelayMs: numberEnv(env.MOCK_DELAY_MS, 35),
    tools: {
      granted: scopesEnv(env.TOOL_PERMISSIONS),
      maxSteps: numberEnv(env.TOOL_MAX_STEPS, 5),
      limits: {
        maxCallsPerTurn: numberEnv(env.TOOL_MAX_CALLS_PER_TURN, 8),
        timeoutMs: numberEnv(env.TOOL_TIMEOUT_MS, 15_000),
        maxResultChars: numberEnv(env.TOOL_MAX_RESULT_CHARS, 6000),
      },
      ...(blankToUndefined(env.TAVILY_API_KEY) ? { tavilyApiKey: blankToUndefined(env.TAVILY_API_KEY) } : {}),
    },
  };
}

/** Unset means the defaults. "none" grants nothing. Unknown names are dropped, never guessed. */
function scopesEnv(value: string | undefined): ToolScope[] {
  const raw = value?.trim();
  if (!raw) return DEFAULT_TOOL_SCOPES;
  const requested = raw.split(',').map((item) => item.trim().toLowerCase());
  return TOOL_SCOPES.filter((scope) => requested.includes(scope));
}

function numberEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
