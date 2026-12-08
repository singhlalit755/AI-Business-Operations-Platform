import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import type { ApiConfig } from './config.js';
import { errorHandler, log } from './http/errors.js';
import { apiRouter, type ApiContext } from './http/routes.js';
import { createPlatform, type Platform } from '@aibop/llm-core';
import type { ToolRuntime } from '@aibop/tools-core';
import { createToolRuntime } from './tools.js';

export interface CreateAppOptions {
  context: ApiContext;
  corsOrigins: string[];
  logRequests?: boolean;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: options.corsOrigins }));
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.setHeader('x-request-id', requestId);
    const started = Date.now();
    res.on('finish', () => {
      if (!options.logRequests) return;
      log('info', 'request', {
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  });
  app.use(apiRouter(options.context));
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.', retryable: false } });
  });
  app.use(errorHandler);
  return app;
}

export function createAppFromConfig(config: ApiConfig, extras?: { logRequests?: boolean; platform?: Platform; tools?: ToolRuntime }): Express {
  const tools = extras?.tools ?? createToolRuntime(config);
  const platform =
    extras?.platform ??
    createPlatform({
      ...(config.openaiApiKey ? { openaiApiKey: config.openaiApiKey } : {}),
      ...(config.anthropicApiKey ? { anthropicApiKey: config.anthropicApiKey } : {}),
      store: config.store === 'memory' ? { kind: 'memory' } : { kind: 'file', dataDir: config.dataDir },
      defaultProvider: config.defaultProvider,
      defaultModels: config.defaultModels,
      systemPrompt: config.systemPrompt,
      timeoutMs: config.timeoutMs,
      maxAttempts: config.maxAttempts,
      maxTokens: config.maxTokens,
      maxHistoryMessages: config.maxHistoryMessages,
      mockDelayMs: config.mockDelayMs,
      toolRuntime: tools,
      maxToolSteps: config.tools.maxSteps,
    });

  return createApp({
    corsOrigins: config.corsOrigins,
    logRequests: extras?.logRequests ?? true,
    context: {
      platform,
      tools,
      maxToolSteps: config.tools.maxSteps,
      defaultProvider: config.defaultProvider,
      defaultModels: config.defaultModels,
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    },
  });
}
