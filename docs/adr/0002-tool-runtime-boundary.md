# ADR 0002: Tools behind a runtime interface

## Status

Accepted for Week 2.

## Decision

Tools live in their own package, `packages/tools-core`. It has no dependency on `llm-core`, and `llm-core` has none on it. The chat loop talks to tools through a two-method interface that `llm-core` defines:

```ts
interface ToolRuntime {
  open(context: { conversationId: string; turnId: string; allow?: string[] }): ToolSession;
}
interface ToolSession {
  readonly definitions: ToolDefinition[];
  execute(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome>;
}
```

`apps/llm-api` builds a `tools-core` runtime and passes it to the chat service. To run tools as a separate service later, write a client that implements `ToolRuntime` over HTTP and pass that instead. The loop does not change.

The loop itself is in `llm-core` because it is the same code path as a plain chat turn: a turn with tools is a turn with more than one model call.

Three smaller choices:

- **The runtime enforces permissions and limits, not the tools.** A new tool declares a scope and gets the call limit, timeout, result cap, and log without writing any of them.
- **The database tool takes structured arguments, not SQL.** This costs joins and arbitrary queries. In return the tool cannot write, cannot leave its tables, and needs no SQL parser to stay safe.
- **The sample ledger runs on Node's built-in SQLite, in memory.** The tool runs real parameterized SQL without a database to install. Week 3 brings PostgreSQL for pgvector, and the query builder moves to it then. This raises the minimum Node version to 22.13.

## Consequences

The `ToolDefinition`, `ToolCall`, and `ToolOutcome` shapes are declared in both packages and must stay structurally the same. The compiler checks this where `llm-api` passes one to the other.

Earlier turns are replayed to the model as their final text. Tool calls and results from earlier turns are stored and shown in the desk, and are not sent back to the model.

There is no approval step before a tool runs. All three tools only read. Human approval arrives with the Week 5 workflow, before any tool that changes something.
