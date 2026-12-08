import { priceFor } from '../catalog.js';
import type { TokenUsage } from '../types.js';

export interface CostQuote {
  costUsd: number;
  estimated: boolean;
}

function roundUsd(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

export function calculateCost(model: string, usage: TokenUsage): CostQuote {
  const { price, known } = priceFor(model);
  const long =
    price.longContext && usage.promptTokens > price.longContext.thresholdTokens
      ? price.longContext
      : undefined;
  const inputRate = long?.inputPerMillion ?? price.inputPerMillion;
  const outputRate = long?.outputPerMillion ?? price.outputPerMillion;
  const cachedRate = long?.cachedInputPerMillion ?? price.cachedInputPerMillion ?? inputRate;

  const cached = Math.min(usage.cachedPromptTokens, usage.promptTokens);
  const cacheWrite = Math.min(usage.cacheWriteTokens, Math.max(0, usage.promptTokens - cached));
  const fresh = Math.max(0, usage.promptTokens - cached - cacheWrite);

  const cacheWriteRate = inputRate * 1.25;
  const cost =
    (fresh * inputRate + cached * cachedRate + cacheWrite * cacheWriteRate + usage.completionTokens * outputRate) /
    1_000_000;

  return {
    costUsd: roundUsd(cost),
    estimated: !known || cacheWrite > 0,
  };
}
