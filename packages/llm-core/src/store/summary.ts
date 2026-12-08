import type { UsageRecord, UsageSummary } from '../types.js';

function roundUsd(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

export function summarizeUsage(records: UsageRecord[]): UsageSummary {
  const byKey = new Map<string, UsageSummary['byModel'][number]>();
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;

  for (const record of records) {
    promptTokens += record.usage.promptTokens;
    completionTokens += record.usage.completionTokens;
    totalTokens += record.usage.totalTokens;
    costUsd += record.costUsd;
    const key = `${record.provider}:${record.model}`;
    const current = byKey.get(key) ?? {
      provider: record.provider,
      model: record.model,
      requests: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    current.requests += 1;
    current.totalTokens += record.usage.totalTokens;
    current.costUsd = roundUsd(current.costUsd + record.costUsd);
    byKey.set(key, current);
  }

  return {
    requests: records.length,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd: roundUsd(costUsd),
    byModel: [...byKey.values()].sort((a, b) => b.costUsd - a.costUsd),
  };
}
