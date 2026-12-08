import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolScope, ToolStatus } from './types.js';

/** One row per tool call, written whether the call ran, failed, or was refused. */
export interface ToolLogRecord {
  id: string;
  conversationId: string;
  turnId: string;
  callId: string;
  tool: string;
  scope?: ToolScope;
  arguments: Record<string, unknown>;
  status: ToolStatus;
  summary: string;
  durationMs: number;
  resultChars: number;
  truncated: boolean;
  /** Internal detail that is not shown to the model. */
  error?: string;
  createdAt: string;
}

export interface ToolLogQuery {
  conversationId?: string;
  limit: number;
}

export interface ToolLogStore {
  append(record: ToolLogRecord): Promise<void>;
  /** Newest first. */
  list(query: ToolLogQuery): Promise<ToolLogRecord[]>;
}

export class MemoryToolLog implements ToolLogStore {
  protected records: ToolLogRecord[] = [];

  async append(record: ToolLogRecord): Promise<void> {
    this.records.push(record);
  }

  async list(query: ToolLogQuery): Promise<ToolLogRecord[]> {
    return select(this.records, query);
  }
}

/** Append-only JSON Lines file. A line that does not parse is skipped on read. */
export class FileToolLog implements ToolLogStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  append(record: ToolLogRecord): Promise<void> {
    const run = this.chain.then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async list(query: ToolLogQuery): Promise<ToolLogRecord[]> {
    await this.chain;
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
    const records: ToolLogRecord[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line) as ToolLogRecord);
      } catch {
        // A partial line from an interrupted write. The rest of the log is still valid.
      }
    }
    return select(records, query);
  }
}

function select(records: ToolLogRecord[], query: ToolLogQuery): ToolLogRecord[] {
  const matching = query.conversationId
    ? records.filter((record) => record.conversationId === query.conversationId)
    : records;
  return matching.slice(-query.limit).reverse();
}
