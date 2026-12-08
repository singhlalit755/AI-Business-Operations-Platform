import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { BUSINESS_TABLES, type TableDef } from '../data/business-db.js';
import { ToolError, type ToolScope, type ToolSpec } from '../types.js';

const OPERATORS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
const AGGREGATES = ['count', 'sum', 'avg', 'min', 'max'] as const;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

type Aggregate = (typeof AGGREGATES)[number];

export interface DatabaseQuery {
  table: string;
  search?: string;
  filters?: Array<{ column: string; op: keyof typeof OPERATORS | 'contains'; value: string | number }>;
  groupBy?: string;
  aggregate?: { fn: Aggregate; column?: string };
  orderBy?: { column: string; direction?: 'asc' | 'desc' };
  limit?: number;
}

export interface DatabaseResult {
  table: string;
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
}

/**
 * Turns a structured request into one SELECT. The model never writes SQL: table
 * and column names are checked against BUSINESS_TABLES, and every value is bound
 * as a parameter, so the tool cannot write or read outside those tables.
 */
export function runDatabaseQuery(db: DatabaseSync, query: DatabaseQuery, scopes: ReadonlySet<ToolScope>): DatabaseResult {
  const table = Object.hasOwn(BUSINESS_TABLES, query.table) ? BUSINESS_TABLES[query.table] : undefined;
  if (!table) {
    throw new ToolError(`Unknown table "${query.table}". Tables: ${Object.keys(BUSINESS_TABLES).join(', ')}.`);
  }
  const canSeeSensitive = scopes.has('data:sensitive');
  const visible = Object.keys(table.columns).filter((column) => canSeeSensitive || !table.sensitive.includes(column));

  const column = (name: string): string => {
    if (!Object.hasOwn(table.columns, name)) {
      throw new ToolError(`Unknown column "${name}" on ${query.table}. Columns: ${visible.join(', ')}.`);
    }
    if (!visible.includes(name)) {
      throw new ToolError(`Column "${name}" on ${query.table} needs the data:sensitive permission, which is not granted.`);
    }
    return `"${name}"`;
  };

  const where: string[] = [];
  const params: SQLInputValue[] = [];

  const search = query.search?.trim();
  if (search) {
    const textColumns = visible.filter((name) => table.columns[name] === 'text');
    where.push(`(${textColumns.map((name) => `"${name}" LIKE ? ESCAPE '\\'`).join(' OR ')})`);
    for (let index = 0; index < textColumns.length; index += 1) params.push(likePattern(search));
  }

  for (const filter of query.filters ?? []) {
    const name = column(filter.column);
    const type = table.columns[filter.column];
    if (filter.op === 'contains') {
      if (type !== 'text') throw new ToolError(`"contains" works on text columns. ${filter.column} is a number.`);
      where.push(`${name} LIKE ? ESCAPE '\\'`);
      params.push(likePattern(String(filter.value)));
      continue;
    }
    where.push(`${name} ${OPERATORS[filter.op]} ?`);
    params.push(type === 'number' ? toNumber(filter.column, filter.value) : String(filter.value));
  }

  const limit = Math.min(Math.max(1, query.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  let sql: string;

  if (query.aggregate) {
    const value = aggregateExpression(query.aggregate, table, column);
    const direction = query.orderBy?.direction === 'asc' ? 'ASC' : 'DESC';
    if (query.groupBy) {
      const group = column(query.groupBy);
      const order = query.orderBy && query.orderBy.column !== 'value' ? column(query.orderBy.column) : '"value"';
      if (query.orderBy && query.orderBy.column !== 'value' && query.orderBy.column !== query.groupBy) {
        throw new ToolError('With groupBy, orderBy.column must be the groupBy column or "value".');
      }
      sql = `SELECT ${group} AS "group", ${value} AS "value", COUNT(*) AS "rows" FROM "${query.table}"${whereSql} GROUP BY ${group} ORDER BY ${order} ${direction}`;
    } else {
      sql = `SELECT ${value} AS "value", COUNT(*) AS "rows" FROM "${query.table}"${whereSql}`;
    }
  } else {
    if (query.groupBy) throw new ToolError('groupBy needs an aggregate, for example { "fn": "sum", "column": "amount" }.');
    const order = query.orderBy ? column(query.orderBy.column) : '"id"';
    const direction = query.orderBy?.direction === 'desc' ? 'DESC' : 'ASC';
    sql = `SELECT ${visible.map((name) => `"${name}"`).join(', ')} FROM "${query.table}"${whereSql} ORDER BY ${order} ${direction}`;
  }

  // One extra row tells us whether the limit cut the result.
  const fetched = db.prepare(`${sql} LIMIT ${limit + 1}`).all(...params);
  const rows = fetched.slice(0, limit).map((row) => {
    const plain: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      plain[key] = typeof value === 'number' ? Number(value.toPrecision(12)) : value;
    }
    return plain;
  });
  return { table: query.table, rows, rowCount: rows.length, truncated: fetched.length > limit };
}

function aggregateExpression(
  aggregate: NonNullable<DatabaseQuery['aggregate']>,
  table: TableDef,
  column: (name: string) => string,
): string {
  if (aggregate.fn === 'count' && !aggregate.column) return 'COUNT(*)';
  if (!aggregate.column) throw new ToolError(`aggregate.column is required for ${aggregate.fn}.`);
  const name = column(aggregate.column);
  if ((aggregate.fn === 'sum' || aggregate.fn === 'avg') && table.columns[aggregate.column] !== 'number') {
    throw new ToolError(`${aggregate.fn} needs a number column. ${aggregate.column} is text.`);
  }
  return `${aggregate.fn.toUpperCase()}(${name})`;
}

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function toNumber(column: string, value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new ToolError(`${column} is a number column. "${value}" is not a number.`);
  return parsed;
}

function schemaGuide(): string {
  return Object.entries(BUSINESS_TABLES)
    .map(([name, table]) => `${name} (${Object.keys(table.columns).join(', ')}): ${table.description}`)
    .join(' ');
}

export function databaseSearchTool(db: DatabaseSync): ToolSpec {
  return {
    name: 'database_search',
    scope: 'data:read',
    description:
      'Read the company\'s own records: expenses, invoices, customers, vendors, and employees. Read-only. ' +
      'Use it for any question about this business\'s money, customers, or staff, and prefer groupBy with an aggregate over adding rows up yourself. ' +
      `Dates are ISO text (YYYY-MM-DD), so gte and lt work on them. Tables: ${schemaGuide()}`,
    inputSchema: {
      type: 'object',
      properties: {
        table: { type: 'string', enum: Object.keys(BUSINESS_TABLES), description: 'Which table to read.' },
        search: { type: 'string', maxLength: 120, description: 'Text to find in any text column of the table.' },
        filters: {
          type: 'array',
          maxItems: 6,
          description: 'Conditions that must all hold.',
          items: {
            type: 'object',
            properties: {
              column: { type: 'string', maxLength: 40 },
              op: { type: 'string', enum: [...Object.keys(OPERATORS), 'contains'] },
              value: { type: ['string', 'number'] },
            },
            required: ['column', 'op', 'value'],
            additionalProperties: false,
          },
        },
        groupBy: { type: 'string', maxLength: 40, description: 'Column to group by. Needs aggregate.' },
        aggregate: {
          type: 'object',
          description: 'Return a computed value instead of rows.',
          properties: {
            fn: { type: 'string', enum: [...AGGREGATES] },
            column: { type: 'string', maxLength: 40, description: 'Required for every fn except count.' },
          },
          required: ['fn'],
          additionalProperties: false,
        },
        orderBy: {
          type: 'object',
          properties: {
            column: { type: 'string', maxLength: 40, description: 'A column, or "value" to sort groups by the aggregate.' },
            direction: { type: 'string', enum: ['asc', 'desc'] },
          },
          required: ['column'],
          additionalProperties: false,
        },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Rows to return. Default ${DEFAULT_LIMIT}.` },
      },
      required: ['table'],
      additionalProperties: false,
    },
    async run(args, context) {
      const result = runDatabaseQuery(db, args as unknown as DatabaseQuery, context.scopes);
      const noun = result.rowCount === 1 ? 'row' : 'rows';
      return {
        content: JSON.stringify(result),
        summary: `${result.rowCount} ${noun} from ${result.table}${result.truncated ? ' (more available)' : ''}`,
      };
    },
  };
}
