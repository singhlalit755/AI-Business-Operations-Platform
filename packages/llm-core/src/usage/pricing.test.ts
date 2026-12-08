import { describe, expect, it } from 'vitest';
import { calculateCost } from './pricing.js';
import type { TokenUsage } from '../types.js';

function usage(partial: Partial<TokenUsage> = {}): TokenUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedPromptTokens: 0,
    cacheWriteTokens: 0,
    ...partial,
  };
}

describe('calculateCost', () => {
  it('prices gpt-5.4-mini input and output at the published rates', () => {
    const quote = calculateCost(
      'gpt-5.4-mini',
      usage({ promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 }),
    );
    expect(quote.costUsd).toBe(5.25);
    expect(quote.estimated).toBe(false);
  });

  it('bills cached prompt tokens at the cached rate', () => {
    const quote = calculateCost(
      'gpt-4.1-mini',
      usage({ promptTokens: 1_000, completionTokens: 0, cachedPromptTokens: 400, totalTokens: 1_000 }),
    );
    const expected = (600 * 0.4 + 400 * 0.1) / 1_000_000;
    expect(quote.costUsd).toBeCloseTo(expected, 8);
    expect(quote.estimated).toBe(false);
  });

  it('uses the Haiku long-context rate above 100k prompt tokens', () => {
    const quote = calculateCost(
      'claude-haiku-5-5',
      usage({ promptTokens: 200_000, completionTokens: 1_000, totalTokens: 201_000 }),
    );
    const expected = (200_000 * 0.5 + 1_000 * 2.5) / 1_000_000;
    expect(quote.costUsd).toBeCloseTo(expected, 8);
  });

  it('flags unknown models as estimates', () => {
    const quote = calculateCost('some-future-model', usage({ promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 }));
    expect(quote.estimated).toBe(true);
    expect(quote.costUsd).toBeGreaterThan(0);
  });
});
