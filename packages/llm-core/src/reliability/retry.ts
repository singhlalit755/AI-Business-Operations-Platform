import { LLMError, isLLMError } from '../errors.js';
import type { ProviderId } from '../types.js';

export interface RetryOptions {
  maxAttempts: number;
  timeoutMs: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  provider?: ProviderId;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'The operation was aborted.');
}

function readStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
    return error.status;
  }
  return undefined;
}

function readRetryAfterMs(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('headers' in error)) return undefined;
  const headers = (error as { headers?: { get?: (name: string) => string | null } }).headers;
  const raw = headers?.get?.('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

export function normalizeProviderError(error: unknown, provider?: ProviderId): LLMError {
  if (isLLMError(error)) return error;
  if (isAbortError(error)) {
    return new LLMError('The model request timed out.', 'TIMEOUT', 504, true, provider, { cause: error });
  }

  const status = readStatus(error);
  const message = error instanceof Error ? error.message : 'The model request failed.';
  const retryAfterMs = readRetryAfterMs(error);

  if (status === 401 || status === 403) {
    return new LLMError(message, 'AUTH', status, false, provider, { cause: error });
  }
  if (status === 400 || status === 404 || status === 422) {
    return new LLMError(message, 'INVALID_REQUEST', 400, false, provider, { cause: error });
  }
  if (status === 408) {
    return new LLMError(message, 'TIMEOUT', 504, true, provider, { cause: error });
  }
  if (status === 429) {
    return new LLMError(message, 'RATE_LIMIT', 429, true, provider, { cause: error, retryAfterMs });
  }
  if (status === 409 || (status !== undefined && status >= 500)) {
    return new LLMError(message, 'UPSTREAM', 502, true, provider, { cause: error });
  }

  const network =
    error instanceof Error &&
    /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up/i.test(error.message);
  if (network) {
    return new LLMError(message, 'UPSTREAM', 502, true, provider, { cause: error });
  }

  return new LLMError(message, 'PROVIDER', 502, false, provider, { cause: error });
}

function backoffMs(attempt: number, baseDelayMs: number, error: LLMError): number {
  if (error.retryAfterMs !== undefined && error.retryAfterMs > 0) {
    return Math.min(error.retryAfterMs, 10_000);
  }
  const exp = baseDelayMs * 2 ** (attempt - 1);
  const jitter = Math.random() * baseDelayMs;
  return Math.min(exp + jitter, 10_000);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LLMError('The request was cancelled.', 'CANCELLED', 499, false));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetry<T>(
  operation: (ctx: { attempt: number; signal: AbortSignal }) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts);
  const baseDelayMs = options.baseDelayMs ?? 250;
  let lastError: LLMError | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw new LLMError('The request was cancelled.', 'CANCELLED', 499, false, options.provider);
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onParentAbort);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      return await operation({ attempt, signal: controller.signal });
    } catch (error) {
      if (options.signal?.aborted) {
        throw new LLMError('The request was cancelled.', 'CANCELLED', 499, false, options.provider, { cause: error });
      }
      lastError = controller.signal.aborted
        ? new LLMError('The model request timed out.', 'TIMEOUT', 504, true, options.provider, { cause: error })
        : normalizeProviderError(error, options.provider);

      const canRetry = attempt < maxAttempts && lastError.retryable;
      if (!canRetry) throw lastError;
      await sleep(backoffMs(attempt, baseDelayMs, lastError), options.signal);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onParentAbort);
    }
  }

  throw lastError ?? new LLMError('The model request failed.', 'PROVIDER', 502, false, options.provider);
}
