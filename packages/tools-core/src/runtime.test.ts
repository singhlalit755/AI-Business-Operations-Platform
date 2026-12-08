import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileToolLog, MemoryToolLog } from './log.js';
import { ToolRuntime } from './runtime.js';
import { validateArguments } from './schema.js';
import { calculatorTool } from './tools/calculator.js';
import { ToolError, type ToolScope, type ToolSpec } from './types.js';

const echo: ToolSpec = {
  name: 'echo',
  scope: 'network',
  description: 'Returns its input.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', maxLength: 5000 }, mode: { type: 'string', enum: ['ok', 'slow', 'crash', 'refuse'] } },
    required: ['text'],
    additionalProperties: false,
  },
  async run(args, context) {
    if (args.mode === 'crash') throw new Error('connection string postgres://user:secret@db');
    if (args.mode === 'refuse') throw new ToolError('Nothing matched.');
    if (args.mode === 'slow') {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        context.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      });
    }
    return { content: String(args.text), summary: 'echoed' };
  },
};

function runtime(granted: ToolScope[], limits = { maxCallsPerTurn: 3, timeoutMs: 50, maxResultChars: 40 }) {
  const log = new MemoryToolLog();
  const tools = new ToolRuntime({ tools: [calculatorTool(), echo], granted, limits, log });
  return { tools, log };
}

const turn = { conversationId: 'conv_1', turnId: 'turn_1' };

describe('ToolRuntime', () => {
  it('offers only tools whose scope is granted and that the request allows', () => {
    const { tools } = runtime(['compute']);
    expect(tools.open(turn).definitions.map((tool) => tool.name)).toEqual(['calculator']);
    expect(tools.list().find((tool) => tool.name === 'echo')?.permitted).toBe(false);

    const all = runtime(['compute', 'network']).tools;
    expect(all.open({ ...turn, allow: ['echo'] }).definitions.map((tool) => tool.name)).toEqual(['echo']);
    expect(all.open({ ...turn, allow: [] }).definitions).toEqual([]);
  });

  it('denies a tool the model was not offered, and logs the attempt', async () => {
    const { tools, log } = runtime(['compute']);
    const outcome = await tools.open(turn).execute({ id: 'c1', name: 'echo', arguments: { text: 'hi' } });
    expect(outcome.status).toBe('denied');
    expect(outcome.content).toMatch(/network permission/);

    const off = await runtime(['compute', 'network'])
      .tools.open({ ...turn, allow: ['calculator'] })
      .execute({ id: 'c2', name: 'echo', arguments: { text: 'hi' } });
    expect(off.status).toBe('denied');

    const records = await log.list({ limit: 10 });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ tool: 'echo', status: 'denied', conversationId: 'conv_1', callId: 'c1' });
  });

  it('rejects arguments that do not match the schema without running the tool', async () => {
    const session = runtime(['compute', 'network']).tools.open(turn);
    const missing = await session.execute({ id: 'c1', name: 'calculator', arguments: {} });
    expect(missing.status).toBe('invalid');
    expect(missing.content).toMatch(/expression is required/);

    const extra = await session.execute({ id: 'c2', name: 'calculator', arguments: { expression: '1', code: 'x' } });
    expect(extra.content).toMatch(/code is not a known argument/);

    const garbled = await session.execute({ id: 'c3', name: 'calculator', arguments: {}, argumentsError: 'Unexpected end of JSON input' });
    expect(garbled.status).toBe('invalid');
  });

  it('stops at the per-turn call limit', async () => {
    const session = runtime(['compute']).tools.open(turn);
    const statuses: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const outcome = await session.execute({ id: `c${index}`, name: 'calculator', arguments: { expression: '1 + 1' } });
      statuses.push(outcome.status);
    }
    expect(statuses).toEqual(['ok', 'ok', 'ok', 'limit']);
  });

  it('times out a slow tool, cuts a long result, and keeps internal errors out of the reply', async () => {
    const { tools, log } = runtime(['network'], { maxCallsPerTurn: 10, timeoutMs: 50, maxResultChars: 40 });
    const session = tools.open(turn);

    const slow = await session.execute({ id: 'c1', name: 'echo', arguments: { text: 'x', mode: 'slow' } });
    expect(slow.status).toBe('timeout');
    expect(slow.durationMs).toBeLessThan(1000);

    const long = await session.execute({ id: 'c2', name: 'echo', arguments: { text: 'a'.repeat(200) } });
    expect(long.status).toBe('ok');
    expect(long.content.startsWith('a'.repeat(40))).toBe(true);
    expect(long.content).toMatch(/Result cut at 40 characters/);

    const crash = await session.execute({ id: 'c3', name: 'echo', arguments: { text: 'x', mode: 'crash' } });
    expect(crash.status).toBe('error');
    expect(crash.content).not.toMatch(/secret/);

    const refused = await session.execute({ id: 'c4', name: 'echo', arguments: { text: 'x', mode: 'refuse' } });
    expect(refused.content).toBe('Nothing matched.');

    const unknown = await session.execute({ id: 'c5', name: 'send_email', arguments: {} });
    expect(unknown.status).toBe('error');
    expect(unknown.content).toMatch(/no tool named "send_email"/);

    const records = await log.list({ limit: 10 });
    expect(records.map((record) => record.status)).toEqual(['error', 'error', 'error', 'ok', 'timeout']);
    expect(records.find((record) => record.callId === 'c3')?.error).toMatch(/secret/);
    expect(records.find((record) => record.callId === 'c2')).toMatchObject({ truncated: true, resultChars: 200 });
  });
});

describe('FileToolLog', () => {
  it('appends records and reads them back newest first', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aibop-tool-log-'));
    try {
      const file = path.join(dir, 'nested', 'tool-log.jsonl');
      const tools = new ToolRuntime({
        tools: [calculatorTool()],
        granted: ['compute'],
        limits: { maxCallsPerTurn: 5, timeoutMs: 1000, maxResultChars: 1000 },
        log: new FileToolLog(file),
      });
      await tools.open(turn).execute({ id: 'c1', name: 'calculator', arguments: { expression: '2 * 21' } });
      await tools.open({ conversationId: 'conv_2', turnId: 'turn_2' }).execute({ id: 'c2', name: 'calculator', arguments: { expression: '1 / 0' } });

      const reopened = new FileToolLog(file);
      const all = await reopened.list({ limit: 10 });
      expect(all.map((record) => record.callId)).toEqual(['c2', 'c1']);
      expect(all[0]).toMatchObject({ status: 'error', summary: 'Division by zero.' });
      expect(await reopened.list({ conversationId: 'conv_1', limit: 10 })).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('validateArguments', () => {
  it('checks nested arrays, enums, and ranges', () => {
    const schema = {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 5 },
        filters: {
          type: 'array',
          maxItems: 1,
          items: {
            type: 'object',
            properties: { op: { type: 'string', enum: ['eq', 'gt'] }, value: { type: ['string', 'number'] } },
            required: ['op', 'value'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    };
    expect(validateArguments(schema, { limit: 3, filters: [{ op: 'eq', value: 4 }] })).toEqual([]);
    expect(validateArguments(schema, { limit: 9 })).toEqual(['limit must be at most 5.']);
    expect(validateArguments(schema, { limit: 1.5 })).toEqual(['limit must be integer.']);
    expect(validateArguments(schema, { filters: [{ op: 'like', value: true }] })).toEqual([
      'filters[0].op must be one of: eq, gt.',
      'filters[0].value must be string or number.',
    ]);
    expect(validateArguments(schema, 'text')).toEqual(['arguments must be object.']);
  });
});
