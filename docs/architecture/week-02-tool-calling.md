# Week 2 — Tool-calling assistant

The assistant from Week 1 can now decide to call a tool, read the result, and answer from it. There are three tools: a calculator, a search over the company's records, and a web search.

```mermaid
flowchart LR
  Web["Next.js desk"] -->|HTTP / SSE| Api["llm-api"]
  Api --> Chat["llm-core: chat loop"]
  Chat -->|tool definitions| Model["OpenAI / Claude / mock"]
  Model -->|tool calls| Chat
  Chat -->|ToolRuntime| Tools["tools-core: runtime"]
  Tools --> Calc["calculator"]
  Tools --> Db["database_search"]
  Tools --> Search["web_search"]
  Db --> Sqlite["SQLite sample ledger"]
  Search --> Tavily["Tavily or Wikipedia"]
  Tools --> Log["tool-log.jsonl"]
```

## One turn

```mermaid
sequenceDiagram
  participant D as Desk
  participant C as Chat loop
  participant M as Model
  participant T as Tool runtime
  D->>C: message, tools on
  C->>T: open session (permissions, limits)
  T-->>C: tool definitions
  loop until the model stops asking, at most TOOL_MAX_STEPS rounds
    C->>M: messages + tool definitions
    M-->>C: text and tool calls
    C->>T: execute each call
    T-->>C: result or refusal
    C-->>D: tool_call, tool_result events
  end
  C->>M: one last round, tool calls forbidden (only if the limit was hit)
  M-->>C: answer
  C-->>D: done, with the answer and the calls
```

1. The desk sends the message with `tools: { enabled: true, allow: [...] }`.
2. The chat loop opens a tool session for the turn. The session lists the tools the model may see.
3. The model is called with those definitions. Its reply is text, tool calls, or both.
4. Each call goes to the runtime, which checks it in this order: per-turn call limit, tool exists, scope granted, tool switched on for this request, arguments parse as JSON, arguments match the schema. Only then does the tool run, under a timeout.
5. The result, or the refusal message, is appended as a tool message and the model is called again.
6. The assistant message is saved with its tool calls. Each model call gets its own usage record, so the ledger counts a two-round turn as two requests.

## What a tool is

A tool is a name, a description written for the model, a JSON Schema for its input, a permission scope, and a `run` function. The schema given to the model is the same one the runtime validates against.

| Tool | Scope | What it does |
| --- | --- | --- |
| `calculator` | `compute` | Parses and evaluates arithmetic with its own parser. No `eval`. |
| `database_search` | `data:read` | Builds one `SELECT` from structured arguments: table, text search, filters, group and aggregate, sort, limit. |
| `web_search` | `network` | Calls Tavily when `TAVILY_API_KEY` is set, otherwise searches Wikipedia. |

The model never writes SQL. Table and column names are checked against a fixed list and every value is a bound parameter. The `salary` column on `employees` needs the extra `data:sensitive` scope.

## Permissions

The operator sets `TOOL_PERMISSIONS` to a list of scopes. A request can switch individual tools off with `allow` and cannot add a scope. A tool the model is not permitted to use is left out of the definitions, and a call to it anyway is refused and logged as `denied`.

## Limits and failures

| Limit | Default | Setting |
| --- | --- | --- |
| Model rounds per turn that may ask for tools | 5 | `TOOL_MAX_STEPS` |
| Tool calls per turn | 8 | `TOOL_MAX_CALLS_PER_TURN` |
| Time per call | 15 s | `TOOL_TIMEOUT_MS` |
| Result size shown to the model | 6000 characters | `TOOL_MAX_RESULT_CHARS` |

A tool failure does not fail the turn. The model receives a message it can act on, such as an unknown column with the list of valid ones, and can retry or say what went wrong. An unexpected exception is replaced by a generic message for the model, and the detail goes to the log only.

## Log

Every call writes one line to `data/tool-log.jsonl`: conversation, turn, tool, scope, arguments, status, duration, result size, and whether the result was cut. `GET /api/v1/tools/logs` reads it, newest first. Statuses are `ok`, `error`, `invalid`, `denied`, `timeout`, and `limit`.

## Boundaries

| Module | Responsibility |
| --- | --- |
| `packages/llm-core` | The turn loop, tool calls in each provider's wire format, the `ToolRuntime` interface |
| `packages/tools-core` | Tool definitions, schema validation, permissions, limits, the log, the three tools |
| `apps/llm-api` | Builds the runtime from configuration and exposes `/api/v1/tools` |
| `apps/web` | Tool switches and a card per call |

`llm-core` and `tools-core` do not import each other. See [ADR 0002](../adr/0002-tool-runtime-boundary.md).
