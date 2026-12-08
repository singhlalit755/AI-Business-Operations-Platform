import type { ProviderId } from './types.js';

export type LLMErrorCode =
  | 'TIMEOUT'
  | 'RATE_LIMIT'
  | 'AUTH'
  | 'INVALID_REQUEST'
  | 'UPSTREAM'
  | 'PROVIDER'
  | 'NOT_CONFIGURED'
  | 'NOT_FOUND'
  | 'STRUCTURED_OUTPUT'
  | 'CANCELLED';

export class LLMError extends Error {
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    readonly code: LLMErrorCode,
    readonly status: number,
    readonly retryable: boolean,
    readonly provider?: ProviderId,
    options?: { cause?: unknown; retryAfterMs?: number },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LLMError';
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

export function isLLMError(error: unknown): error is LLMError {
  return error instanceof LLMError;
}
