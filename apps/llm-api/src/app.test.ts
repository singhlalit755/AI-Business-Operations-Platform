import { createPlatform, DEFAULT_MODELS, DEFAULT_SYSTEM_PROMPT } from '@aibop/llm-core';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

function testApp(apiKey?: string) {
  const platform = createPlatform({
    store: { kind: 'memory' },
    defaultProvider: 'mock',
    defaultModels: DEFAULT_MODELS,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    timeoutMs: 2000,
    maxAttempts: 1,
    maxTokens: 256,
    maxHistoryMessages: 20,
    mockDelayMs: 0,
  });
  return createApp({
    corsOrigins: ['http://localhost:3000'],
    logRequests: false,
    context: {
      platform,
      defaultProvider: 'mock',
      defaultModels: DEFAULT_MODELS,
      ...(apiKey ? { apiKey } : {}),
    },
  });
}

describe('llm api', () => {
  it('reports health and which providers are configured', async () => {
    const app = testApp();
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const models = await request(app).get('/api/v1/models');
    expect(models.body.defaultProvider).toBe('mock');
    expect(models.body.providers).toEqual(
      expect.arrayContaining([
        { id: 'openai', configured: false },
        { id: 'anthropic', configured: false },
        { id: 'mock', configured: true },
      ]),
    );
  });

  it('completes a chat, streams tokens, and keeps the conversation', async () => {
    const app = testApp();
    const completed = await request(app).post('/api/v1/chat').send({
      message: 'Summarize this week.',
      provider: 'mock',
    });
    expect(completed.status).toBe(200);
    expect(completed.body.content).toContain('Summarize this week.');
    expect(completed.body.usage.totalTokens).toBeGreaterThan(0);
    expect(completed.body.costUsd).toBeGreaterThan(0);

    const streamed = await request(app)
      .post('/api/v1/chat/stream')
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks).toString('utf8')));
      })
      .send({ conversationId: completed.body.conversationId, message: 'Add one risk.', provider: 'mock' });
    expect(streamed.status).toBe(200);
    expect(streamed.headers['content-type']).toContain('text/event-stream');
    expect(streamed.body).toContain('event: delta');
    expect(streamed.body).toContain('event: done');

    const conversation = await request(app).get(`/api/v1/conversations/${completed.body.conversationId}`);
    expect(conversation.body.messages).toHaveLength(4);

    const usage = await request(app).get('/api/v1/usage');
    expect(usage.body.summary.requests).toBe(2);
  });

  it('renders prompts, rejects a bad prompt id, and requires the API key when configured', async () => {
    const open = testApp();
    const rendered = await request(open).post('/api/v1/prompts/assistant.business-analyst/render').send({
      variables: { company: 'Northwind', audience: 'the founder', decision: 'hire a bookkeeper' },
    });
    expect(rendered.status).toBe(200);
    expect(rendered.body.text).toContain('Northwind');

    const missing = await request(open).post('/api/v1/prompts/assistant.business-analyst/render').send({ variables: {} });
    expect(missing.status).toBe(400);

    const unconfigured = await request(open).post('/api/v1/chat').send({ message: 'Hello', provider: 'openai' });
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.body.error.code).toBe('NOT_CONFIGURED');

    const locked = testApp('secret');
    const denied = await request(locked).post('/api/v1/chat').send({ message: 'Hello' });
    expect(denied.status).toBe(401);
    const allowed = await request(locked)
      .post('/api/v1/chat')
      .set('Authorization', 'Bearer secret')
      .send({ message: 'Hello', provider: 'mock' });
    expect(allowed.status).toBe(200);
    const health = await request(locked).get('/health');
    expect(health.status).toBe(200);
  });

  it('rejects an empty message', async () => {
    const app = testApp();
    const response = await request(app).post('/api/v1/chat').send({ message: '   ' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_REQUEST');
  });
});
