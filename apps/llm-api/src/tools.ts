import path from 'node:path';
import {
  FileToolLog,
  MemoryToolLog,
  TavilyBackend,
  ToolRuntime,
  WikipediaBackend,
  calculatorTool,
  databaseSearchTool,
  openBusinessDatabase,
  webSearchTool,
  type SearchBackend,
} from '@aibop/tools-core';
import type { ApiConfig } from './config.js';

/** Builds the tool set this service offers. Tests pass their own search backend. */
export function createToolRuntime(config: ApiConfig, overrides?: { search?: SearchBackend }): ToolRuntime {
  const search =
    overrides?.search ??
    (config.tools.tavilyApiKey ? new TavilyBackend(config.tools.tavilyApiKey) : new WikipediaBackend());
  return new ToolRuntime({
    tools: [calculatorTool(), databaseSearchTool(openBusinessDatabase()), webSearchTool(search)],
    granted: config.tools.granted,
    limits: config.tools.limits,
    log: config.store === 'memory' ? new MemoryToolLog() : new FileToolLog(path.join(config.dataDir, 'tool-log.jsonl')),
  });
}
