import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAppFromConfig } from './app.js';
import { loadConfig } from './config.js';
import { createToolRuntime } from './tools.js';

function testApp(env: Record<string, string> = {}) {
  const config = loadConfig({ STORE: 'memory', DEFAULT_PROVIDER: 'mock', MOCK_DELAY_MS: '1', ...env });
  const searches: string[] = [];
  const tools = createToolRuntime(config, {
    search: {
      name: 'stub',
      search: async (query) => {
        searches.push(query);
        return [{ title: 'Competitor overview', url: 'https://example.com/overview', snippet: 'Three firms lead the market.' }];
      },
    },
  });
  return { app: createAppFromConfig(config, { logRequests: false, tools }), searches };
}

function sse(app: ReturnType<typeof testApp>['app'], body: Record<string, unknown>) {
  return request(app)
    .post('/api/v1/chat/stream')
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => callback(null, Buffer.concat(chunks).toString('utf8')));
    })
    .send(body);
}

describe('tool calling over HTTP', () => {
  it('lists tools with their scope, schema, and limits', async () => {
    const { app } = testApp();
    const response = await request(app).get('/api/v1/tools');
    expect(response.status).toBe(200);
    expect(response.body.tools.map((tool: { name: string }) => tool.name)).toEqual(['calculator', 'database_search', 'web_search']);
    expect(response.body.tools.every((tool: { permitted: boolean }) => tool.permitted)).toBe(true);
    expect(response.body.tools[0].inputSchema.required).toEqual(['expression']);
    expect(response.body.granted).toEqual(['compute', 'data:read', 'network']);
    expect(response.body.limits).toEqual({ maxCallsPerTurn: 8, timeoutMs: 15000, maxResultChars: 6000, maxSteps: 5 });
  });

  it('runs the calculator and the database in one conversation and logs both calls', async () => {
    const { app } = testApp();
    const math = await request(app).post('/api/v1/chat').send({ message: 'What is 18% of 42,500 plus 1,200?', tools: { enabled: true } });
    expect(math.status).toBe(200);
    expect(math.body.toolCalls).toHaveLength(1);
    expect(math.body.toolCalls[0]).toMatchObject({ name: 'calculator', status: 'ok', summary: '18% * 42500 + 1200 = 8850' });
    expect(math.body.content).toContain('8850');

    const streamed = await sse(app, {
      conversationId: math.body.conversationId,
      message: 'Break down our expenses by category.',
      tools: { enabled: true },
    });
    expect(streamed.body).toContain('event: tool_call');
    expect(streamed.body).toContain('event: tool_result');
    expect(streamed.body).toContain('Payroll: 128900');

    const conversation = await request(app).get(`/api/v1/conversations/${math.body.conversationId}`);
    expect(conversation.body.messages).toHaveLength(4);
    expect(conversation.body.messages[3].toolCalls[0]).toMatchObject({ name: 'database_search', status: 'ok' });

    const logs = await request(app).get('/api/v1/tools/logs').query({ conversationId: math.body.conversationId });
    expect(logs.body.logs.map((log: { tool: string }) => log.tool)).toEqual(['database_search', 'calculator']);
    expect(logs.body.logs[1]).toMatchObject({ status: 'ok', scope: 'compute', arguments: { expression: '18% * 42500 + 1200' } });

    // Each tool turn is two model calls: one that asks for the tool, one that answers.
    const usage = await request(app).get('/api/v1/usage');
    expect(usage.body.summary.requests).toBe(4);
  });

  it('uses web search and the database together for a mixed request', async () => {
    const { app, searches } = testApp();
    const response = await request(app)
      .post('/api/v1/chat')
      .send({ message: 'Analyze our expenses and research three competitors.', tools: { enabled: true } });
    expect(response.body.toolCalls.map((call: { name: string }) => call.name)).toEqual(['database_search', 'web_search']);
    expect(searches).toHaveLength(1);
    expect(response.body.content).toContain('https://example.com/overview');
  });

  it('does not offer a tool the request switched off or the operator did not grant', async () => {
    const { app, searches } = testApp();
    const narrowed = await request(app)
      .post('/api/v1/chat')
      .send({ message: 'Analyze our expenses and research three competitors.', tools: { enabled: true, allow: ['database_search'] } });
    expect(narrowed.body.toolCalls.map((call: { name: string }) => call.name)).toEqual(['database_search']);
    expect(searches).toHaveLength(0);

    const offline = testApp({ TOOL_PERMISSIONS: 'compute' });
    const listed = await request(offline.app).get('/api/v1/tools');
    expect(listed.body.tools.map((tool: { name: string; permitted: boolean }) => [tool.name, tool.permitted])).toEqual([
      ['calculator', true],
      ['database_search', false],
      ['web_search', false],
    ]);
    const denied = await request(offline.app)
      .post('/api/v1/chat')
      .send({ message: 'Break down our expenses by category.', tools: { enabled: true, allow: ['database_search'] } });
    expect(denied.status).toBe(200);
    expect(denied.body.toolCalls).toBeUndefined();
  });

  it('leaves tools out entirely unless the request turns them on', async () => {
    const { app } = testApp();
    const response = await request(app).post('/api/v1/chat').send({ message: 'What is 2 + 2?' });
    expect(response.body.toolCalls).toBeUndefined();
    const logs = await request(app).get('/api/v1/tools/logs');
    expect(logs.body.logs).toEqual([]);
  });

  it('validates the tools field and the log query', async () => {
    const { app } = testApp();
    const bad = await request(app).post('/api/v1/chat').send({ message: 'Hi', tools: { enabled: 'yes' } });
    expect(bad.status).toBe(400);
    const badLimit = await request(app).get('/api/v1/tools/logs').query({ limit: 0 });
    expect(badLimit.status).toBe(400);
  });
});
