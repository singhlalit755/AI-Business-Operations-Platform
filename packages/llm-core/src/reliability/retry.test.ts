import { describe, expect, it } from 'vitest';
import { LLMError } from '../errors.js';
import { normalizeProviderError, withRetry } from './retry.js';

describe('withRetry', () => {
  it('retries a retryable failure and then returns the success', async () => {
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new LLMError('busy', 'UPSTREAM', 502, true);
        return 'ok';
      },
      { maxAttempts: 3, timeoutMs: 1000, baseDelayMs: 0 },
    );
    expect(value).toBe('ok');
    expect(calls).toBe(3);
  });

  it('does not retry an invalid request', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new LLMError('bad schema', 'INVALID_REQUEST', 400, false);
        },
        { maxAttempts: 3, timeoutMs: 1000, baseDelayMs: 0 },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(calls).toBe(1);
  });

  it('times out an operation that ignores the abort signal', async () => {
    await expect(
      withRetry(
        ({ signal }) =>
          new Promise((resolve, reject) => {
            void resolve;
            signal.addEventListener('abort', () => {
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
          }),
        { maxAttempts: 1, timeoutMs: 30, baseDelayMs: 0 },
      ),
    ).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
  });

  it('maps provider HTTP statuses', () => {
    expect(normalizeProviderError({ status: 429, message: 'slow down' }).code).toBe('RATE_LIMIT');
    expect(normalizeProviderError({ status: 401, message: 'no' }).retryable).toBe(false);
    expect(normalizeProviderError(new Error('socket hang up')).code).toBe('UPSTREAM');
  });
});
