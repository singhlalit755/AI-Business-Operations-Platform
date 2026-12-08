import type { ModelCatalogEntry, ProviderId } from './types.js';

/**
 * List prices reviewed 2026-12-08 from the OpenAI and Anthropic pricing pages.
 * Cached input is billed when the provider reports cache reads. Cache writes are
 * estimated at 1.25× input because the write TTL changes the real rate.
 * Unknown model ids fall back to a mid-range estimate and are flagged.
 */
export const MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    provider: 'openai',
    id: 'gpt-5.4-mini',
    label: 'GPT-5.4 mini',
    description: 'Default OpenAI model. Fast, strong at coding and tool use.',
    temperature: false,
    price: { inputPerMillion: 0.75, outputPerMillion: 4.5, cachedInputPerMillion: 0.075 },
  },
  {
    provider: 'openai',
    id: 'gpt-5.4-nano',
    label: 'GPT-5.4 nano',
    description: 'Smaller OpenAI model for high-volume classification and routing.',
    temperature: false,
    price: { inputPerMillion: 0.2, outputPerMillion: 1.25, cachedInputPerMillion: 0.02 },
  },
  {
    provider: 'openai',
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    description: 'Low-cost OpenAI model for short operational tasks.',
    temperature: false,
    price: { inputPerMillion: 0.2, outputPerMillion: 1.2, cachedInputPerMillion: 0.02 },
  },
  {
    provider: 'openai',
    id: 'gpt-4.1-mini',
    label: 'GPT-4.1 mini',
    description: 'Non-reasoning OpenAI model. Temperature is supported.',
    temperature: true,
    price: { inputPerMillion: 0.4, outputPerMillion: 1.6, cachedInputPerMillion: 0.1 },
  },
  {
    provider: 'openai',
    id: 'gpt-4.1',
    label: 'GPT-4.1',
    description: 'Larger non-reasoning OpenAI model with a 1M context window.',
    temperature: true,
    price: { inputPerMillion: 2, outputPerMillion: 8, cachedInputPerMillion: 0.5 },
  },
  {
    provider: 'anthropic',
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    description: 'Default Claude model. Fastest current Haiku, with a higher rate past 100k tokens.',
    temperature: true,
    price: {
      inputPerMillion: 0.1,
      outputPerMillion: 0.5,
      cachedInputPerMillion: 0.01,
      longContext: {
        thresholdTokens: 100_000,
        inputPerMillion: 0.5,
        outputPerMillion: 2.5,
        cachedInputPerMillion: 0.05,
      },
    },
  },
  {
    provider: 'anthropic',
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    description: 'Balanced Claude model for longer business analysis.',
    temperature: true,
    price: { inputPerMillion: 2, outputPerMillion: 10, cachedInputPerMillion: 0.1 },
  },
  {
    provider: 'anthropic',
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    description: 'Highest-capability Claude model in the current lineup.',
    temperature: true,
    price: { inputPerMillion: 4, outputPerMillion: 20, cachedInputPerMillion: 0.2 },
  },
  {
    provider: 'mock',
    id: 'mock-business-assistant',
    label: 'Local mock',
    description: 'Deterministic assistant used when provider keys are not set.',
    temperature: true,
    price: { inputPerMillion: 0.1, outputPerMillion: 0.4 },
  },
];

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  openai: 'gpt-5.4-mini',
  anthropic: 'claude-haiku-5-5',
  mock: 'mock-business-assistant',
};

export const DEFAULT_SYSTEM_PROMPT =
  'You are a precise business operations assistant. Answer clearly, state assumptions, and prefer concrete next actions over general advice.';

const UNKNOWN_PRICE = { inputPerMillion: 1, outputPerMillion: 4, cachedInputPerMillion: 0.1 };

export function findModel(provider: ProviderId, model: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG.find((entry) => entry.provider === provider && entry.id === model);
}

export function priceFor(model: string): { price: ModelCatalogEntry['price']; known: boolean } {
  const entry = MODEL_CATALOG.find((item) => item.id === model);
  if (!entry) return { price: UNKNOWN_PRICE, known: false };
  return { price: entry.price, known: true };
}

export function modelAcceptsTemperature(provider: ProviderId, model: string): boolean {
  const entry = findModel(provider, model);
  if (!entry) return true;
  return entry.temperature;
}
