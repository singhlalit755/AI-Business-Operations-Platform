import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response, Router } from 'express';
import { Router as createRouter } from 'express';
import {
  DEFAULT_SYSTEM_PROMPT,
  LLMError,
  MODEL_CATALOG,
  type ChatStreamEvent,
  type Platform,
  type ProviderId,
} from '@aibop/llm-core';
import type { ToolRuntime } from '@aibop/tools-core';
import { errorBody } from './errors.js';
import {
  chatSchema,
  createConversationSchema,
  renderPromptSchema,
  savePromptSchema,
  toolLogQuerySchema,
} from './schemas.js';

export interface ApiContext {
  platform: Platform;
  /** Omit to serve chat only. The tool routes then report an empty set. */
  tools?: ToolRuntime;
  maxToolSteps?: number;
  defaultProvider: ProviderId;
  defaultModels: Record<ProviderId, string>;
  apiKey?: string;
}

export function apiRouter(context: ApiContext): Router {
  const router = createRouter();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'llm-api', time: new Date().toISOString() });
  });

  router.use((req, res, next) => {
    if (!context.apiKey || req.path === '/health') {
      next();
      return;
    }
    const header = req.header('authorization') ?? '';
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : undefined;
    const provided = bearer || req.header('x-api-key') || '';
    if (!provided || !safeEqual(provided, context.apiKey)) {
      res.status(401).json({
        error: { code: 'AUTH', message: 'Provide the API key in Authorization: Bearer or x-api-key.', retryable: false },
      });
      return;
    }
    next();
  });

  router.get('/api/v1/models', (_req, res) => {
    res.json({
      defaultProvider: context.defaultProvider,
      defaultModels: context.defaultModels,
      providers: context.platform.providers.list(),
      models: MODEL_CATALOG.map((entry) => ({
        provider: entry.provider,
        id: entry.id,
        label: entry.label,
        description: entry.description,
        temperature: entry.temperature,
        inputPerMillion: entry.price.inputPerMillion,
        outputPerMillion: entry.price.outputPerMillion,
      })),
    });
  });

  router.get('/api/v1/usage', asyncHandler(async (_req, res) => {
    const [summary, recent] = await Promise.all([
      context.platform.store.usageSummary(),
      context.platform.store.listUsage(50),
    ]);
    res.json({ summary, recent });
  }));

  router.get('/api/v1/conversations', asyncHandler(async (req, res) => {
    const limit = clampLimit(req.query.limit, 50, 100);
    const conversations = await context.platform.store.listConversations(limit);
    res.json({ conversations });
  }));

  router.post('/api/v1/conversations', asyncHandler(async (req, res) => {
    const body = createConversationSchema.parse(req.body ?? {});
    const provider = body.provider ?? context.defaultProvider;
    context.platform.providers.require(provider);
    const conversation = await context.platform.store.createConversation({
      title: body.title ?? 'New conversation',
      provider,
      model: body.model ?? context.defaultModels[provider],
      systemPrompt: body.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
    });
    res.status(201).json({ conversation });
  }));

  router.get('/api/v1/conversations/:id', asyncHandler(async (req, res) => {
    const conversation = await requireConversation(context, routeParam(req.params.id));
    const messages = await context.platform.store.listMessages(conversation.id);
    res.json({ conversation, messages });
  }));

  router.delete('/api/v1/conversations/:id', asyncHandler(async (req, res) => {
    await context.platform.store.deleteConversation(routeParam(req.params.id));
    res.status(204).end();
  }));

  router.get('/api/v1/prompts', asyncHandler(async (_req, res) => {
    res.json({ prompts: await context.platform.prompts.list() });
  }));

  router.post('/api/v1/prompts', asyncHandler(async (req, res) => {
    const body = savePromptSchema.parse(req.body);
    const prompt = await context.platform.prompts.save(body);
    res.status(201).json({ prompt });
  }));

  router.get('/api/v1/prompts/:id', asyncHandler(async (req, res) => {
    const prompt = await context.platform.prompts.require(routeParam(req.params.id));
    res.json({ prompt });
  }));

  router.post('/api/v1/prompts/:id/render', asyncHandler(async (req, res) => {
    const body = renderPromptSchema.parse(req.body ?? {});
    const variables = Object.fromEntries(Object.entries(body.variables).map(([key, value]) => [key, String(value)]));
    const text = await context.platform.prompts.render(routeParam(req.params.id), variables);
    res.json({ text });
  }));

  router.get('/api/v1/tools', (_req, res) => {
    res.json({
      tools: context.tools?.list() ?? [],
      granted: context.tools?.grantedScopes() ?? [],
      limits: context.tools ? { ...context.tools.limits, maxSteps: context.maxToolSteps ?? 5 } : null,
    });
  });

  router.get('/api/v1/tools/logs', asyncHandler(async (req, res) => {
    const query = toolLogQuerySchema.parse(req.query);
    const logs = context.tools
      ? await context.tools.log.list({
          limit: query.limit,
          ...(query.conversationId ? { conversationId: query.conversationId } : {}),
        })
      : [];
    res.json({ logs });
  }));

  router.post('/api/v1/chat', asyncHandler(async (req, res) => {
    const input = chatSchema.parse(req.body);
    const result = await context.platform.chat.complete(input);
    res.json(result);
  }));

  router.post('/api/v1/chat/stream', asyncHandler(async (req, res) => {
    const input = chatSchema.parse(req.body);
    await writeEventStream(res, context.platform.chat.stream(input, abortOnClose(res)));
  }));

  return router;
}

function abortOnClose(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

async function writeEventStream(res: Response, events: AsyncIterable<ChatStreamEvent>): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  try {
    for await (const event of events) {
      if (res.writableEnded) break;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
  } catch (error) {
    if (!res.writableEnded) {
      const mapped = errorBody(error).body.error;
      const payload = { type: 'error', code: mapped.code, message: mapped.message, retryable: mapped.retryable };
      res.write(`event: error\ndata: ${JSON.stringify(payload)}\n\n`);
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

async function requireConversation(context: ApiContext, id: string) {
  const conversation = await context.platform.store.getConversation(id);
  if (!conversation) throw new LLMError('Conversation not found.', 'NOT_FOUND', 404, false);
  return conversation;
}

function routeParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === 'string' ? Number(value) : fallback;
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function safeEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
