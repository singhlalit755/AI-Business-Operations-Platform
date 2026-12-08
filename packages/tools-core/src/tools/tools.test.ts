import { describe, expect, it } from 'vitest';
import { openBusinessDatabase } from '../data/business-db.js';
import { ToolError, type ToolContext, type ToolScope } from '../types.js';
import { calculatorTool, evaluateExpression } from './calculator.js';
import { databaseSearchTool, runDatabaseQuery } from './database-search.js';
import { stripHtml, webSearchTool, type SearchBackend } from './web-search.js';

function context(scopes: ToolScope[] = ['compute', 'data:read', 'network']): ToolContext {
  return { signal: new AbortController().signal, scopes: new Set(scopes), conversationId: 'conv_test' };
}

describe('calculator', () => {
  it('follows precedence, percent, powers, and functions', () => {
    expect(evaluateExpression('2 + 3 * 4')).toBe(14);
    expect(evaluateExpression('(2 + 3) * 4')).toBe(20);
    expect(evaluateExpression('18% * 42500 + 1200')).toBe(8850);
    expect(evaluateExpression('-2 ^ 2')).toBe(-4);
    expect(evaluateExpression('2 ^ 3 ^ 2')).toBe(512);
    expect(evaluateExpression('round((48200 - 41750) / 41750 * 100, 1)')).toBe(15.4);
    expect(evaluateExpression('0.1 + 0.2')).toBe(0.3);
    expect(evaluateExpression('10 mod 4 + max(1, 7, 3)')).toBe(9);
  });

  it('refuses anything that is not arithmetic', () => {
    expect(() => evaluateExpression('process.exit(1)')).toThrow(ToolError);
    expect(() => evaluateExpression('1 / 0')).toThrow(/Division by zero/);
    expect(() => evaluateExpression('2 +')).toThrow(/ends too early/);
    expect(() => evaluateExpression('42,500 * 2')).toThrow(ToolError);
    expect(() => evaluateExpression('constructor(1)')).toThrow(/Unknown function/);
    expect(() => evaluateExpression('toString + 1')).toThrow(/Unknown name/);
  });

  it('returns the expression and result as JSON', async () => {
    const result = await calculatorTool().run({ expression: '12 * 12' }, context());
    expect(JSON.parse(result.content)).toEqual({ expression: '12 * 12', result: 144 });
  });
});

describe('database search', () => {
  const db = openBusinessDatabase();
  const read = new Set<ToolScope>(['data:read']);

  it('groups and sums expenses', () => {
    const result = runDatabaseQuery(
      db,
      { table: 'expenses', groupBy: 'category', aggregate: { fn: 'sum', column: 'amount' } },
      read,
    );
    expect(result.rows[0]).toMatchObject({ group: 'Payroll', value: 128900 });
    expect(result.rows.find((row) => row.group === 'Rent')).toMatchObject({ value: 12600, rows: 3 });
  });

  it('filters, searches, and reports when the limit cut the result', () => {
    const overdue = runDatabaseQuery(db, { table: 'invoices', filters: [{ column: 'status', op: 'eq', value: 'overdue' }] }, read);
    expect(overdue.rowCount).toBe(4);

    const september = runDatabaseQuery(
      db,
      { table: 'expenses', search: 'aws', filters: [{ column: 'date', op: 'gte', value: '2026-09-01' }] },
      read,
    );
    expect(september.rows).toHaveLength(1);
    expect(september.rows[0]).toMatchObject({ vendor: 'AWS', amount: 2710 });

    const limited = runDatabaseQuery(db, { table: 'expenses', limit: 5 }, read);
    expect(limited.rowCount).toBe(5);
    expect(limited.truncated).toBe(true);
  });

  it('treats a quote or wildcard in a value as text, not SQL', () => {
    const injected = runDatabaseQuery(
      db,
      { table: 'customers', filters: [{ column: 'name', op: 'eq', value: "x' OR '1'='1" }] },
      read,
    );
    expect(injected.rowCount).toBe(0);
    const wildcard = runDatabaseQuery(db, { table: 'customers', search: '%' }, read);
    expect(wildcard.rowCount).toBe(0);
  });

  it('rejects unknown tables and columns with a message the model can act on', () => {
    expect(() => runDatabaseQuery(db, { table: 'sqlite_master' }, read)).toThrow(/Unknown table/);
    expect(() => runDatabaseQuery(db, { table: 'constructor' }, read)).toThrow(/Unknown table/);
    expect(() => runDatabaseQuery(db, { table: 'expenses', orderBy: { column: 'toString' } }, read)).toThrow(/Unknown column/);
    expect(() =>
      runDatabaseQuery(db, { table: 'expenses', filters: [{ column: 'amount; DROP TABLE expenses', op: 'eq', value: 1 }] }, read),
    ).toThrow(/Unknown column/);
  });

  it('hides salary unless data:sensitive is granted', async () => {
    const hidden = runDatabaseQuery(db, { table: 'employees' }, read);
    expect(hidden.rows[0]).not.toHaveProperty('salary');
    expect(() =>
      runDatabaseQuery(db, { table: 'employees', aggregate: { fn: 'avg', column: 'salary' } }, read),
    ).toThrow(/data:sensitive/);

    const tool = databaseSearchTool(db);
    const shown = await tool.run({ table: 'employees', limit: 1 }, context(['data:read', 'data:sensitive']));
    expect(JSON.parse(shown.content).rows[0]).toHaveProperty('salary', 148000);
  });
});

describe('web search', () => {
  it('returns hits from the backend and names the source', async () => {
    const backend: SearchBackend = {
      name: 'stub',
      search: async (query, limit) =>
        [{ title: `About ${query}`, url: 'https://example.com/a', snippet: 'A snippet.' }].slice(0, limit),
    };
    const result = await webSearchTool(backend).run({ query: 'pgvector' }, context());
    expect(JSON.parse(result.content)).toEqual({
      query: 'pgvector',
      source: 'stub',
      results: [{ title: 'About pgvector', url: 'https://example.com/a', snippet: 'A snippet.' }],
    });
    expect(result.summary).toBe('1 result from stub for "pgvector"');
  });

  it('turns a network failure into a message for the model', async () => {
    const backend: SearchBackend = {
      name: 'stub',
      search: async () => {
        throw new TypeError('fetch failed');
      },
    };
    await expect(webSearchTool(backend).run({ query: 'anything' }, context())).rejects.toThrow(/could not be reached/);
  });

  it('strips markup from snippets', () => {
    expect(stripHtml('<span class="m">Post</span>gres &amp; &quot;vectors&quot;')).toBe('Postgres & "vectors"');
  });
});
