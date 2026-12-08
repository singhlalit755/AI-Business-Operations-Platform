import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { isLLMError } from '@aibop/llm-core';

export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    retryable: boolean;
    provider?: string;
    issues?: Array<{ path: string; message: string }>;
  };
}

export function errorBody(error: unknown): { status: number; body: ErrorResponse } {
  if (error instanceof ZodError) {
    return {
      status: 400,
      body: {
        error: {
          code: 'INVALID_REQUEST',
          message: 'Request validation failed.',
          retryable: false,
          issues: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      },
    };
  }

  if (isLLMError(error)) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          ...(error.provider ? { provider: error.provider } : {}),
        },
      },
    };
  }

  if (error instanceof SyntaxError) {
    return {
      status: 400,
      body: { error: { code: 'INVALID_REQUEST', message: 'Request body must be JSON.', retryable: false } },
    };
  }

  return {
    status: 500,
    body: { error: { code: 'PROVIDER', message: 'Unexpected server error.', retryable: false } },
  };
}

export function log(level: 'info' | 'error', message: string, fields?: Record<string, unknown>): void {
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  void next;
  const mapped = errorBody(error);
  if (mapped.status >= 500 && mapped.body.error.code !== 'NOT_CONFIGURED') {
    log('error', 'request failed', {
      path: req.path,
      code: mapped.body.error.code,
      detail: error instanceof Error ? error.message : 'unknown',
    });
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(mapped.status).json(mapped.body);
};
