# AI Business Operations Platform

An operations desk where a business can ask questions, and later upload documents, delegate tasks, and run specialist agents. This repository is one project with separate modules so each one can become its own service.

Week 1 is the LLM platform: a chat desk on top of a reusable model layer. Week 2 adds tool calling: the assistant decides when to use a calculator, the company's records, or web search.

## Week 2 deliverable

An assistant that selects tools, runs them, and answers from their results:

- Tool definitions with JSON Schema inputs, sent to OpenAI and Claude in each provider's format
- A calculator with its own expression parser
- A search over company records that builds parameterized SQL from structured arguments
- A web search tool, using Tavily with a key or Wikipedia without one
- Permission scopes set by the operator, and per-request tool switches
- Limits on model rounds, calls per turn, time per call, and result size
- A log of every call, including refused ones
- Tool calls shown in the desk as they run, and kept with the conversation

Design notes are in [docs/architecture/week-02-tool-calling.md](docs/architecture/week-02-tool-calling.md).

## Week 1 deliverable

A working chatbot with:

- OpenAI and Claude behind one provider interface, plus a local mock provider so the desk runs before you add keys
- Prompt templates with variables
- Streaming responses
- Conversation history that survives an API restart
- Structured JSON output
- Token usage and dollar cost
- Timeouts, retries, and typed errors
- A Next.js chat desk

## Layout

```text
apps/llm-api        HTTP service. Deploy this on its own later.
apps/web            Next.js desk. Talks to the API only.
packages/llm-core   Providers, prompts, history, cost, retries, the tool-calling turn loop.
packages/tools-core Tool runtime: schemas, permissions, limits, log, and the three tools.
docs/architecture   One diagram per week.
docs/adr            Why the modules are split this way.
```

Weeks 3–7 add retrieval, memory, workflows, evaluation, and specialist agents as further modules. Provider SDKs stay behind the API.

## Run it locally

Requirements: Node.js 22.13 or newer. The company-records tool uses Node's built-in SQLite.

```bash
npm install
copy .env.example .env
npm test
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The API listens on [http://localhost:4000](http://localhost:4000).

With an empty `.env`, the desk uses the mock provider. The mock picks tools by keyword, so it shows the tool loop working and does not show a model reasoning about which tool to use. That needs a provider key. Add a key and restart `npm run dev` to call a live model:

```text
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
DEFAULT_PROVIDER=openai
```

`DEFAULT_PROVIDER` may be `openai`, `anthropic`, or `mock`. When it is unset, the API picks OpenAI if that key exists, otherwise Claude, otherwise mock.

Useful scripts:

| Script | What it does |
| --- | --- |
| `npm run dev` | API and web together |
| `npm run dev:api` | API only, with reload |
| `npm run dev:web` | Desk only |
| `npm test` | Unit and API tests |
| `npm run typecheck` | Typecheck every package |

Conversation history and the cost ledger are stored in `data/store.json`. Set `STORE=memory` to keep them in process memory. Set `API_KEY` to require `Authorization: Bearer <key>` on every route except `/health`.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Process is up |
| GET | `/api/v1/models` | Providers, models, and list prices |
| POST | `/api/v1/chat` | One completion |
| POST | `/api/v1/chat/stream` | Server-sent events: `start`, `delta`, `usage`, `done`, `error` |
| GET | `/api/v1/conversations` | Recent conversations |
| GET | `/api/v1/conversations/:id` | Conversation and messages |
| DELETE | `/api/v1/conversations/:id` | Delete the transcript. Usage records stay |
| GET/POST | `/api/v1/prompts` | List or save a template |
| POST | `/api/v1/prompts/:id/render` | Fill `{{variables}}` |
| GET | `/api/v1/usage` | Cost ledger |
| GET | `/api/v1/tools` | Tools, their scopes and schemas, and the limits |
| GET | `/api/v1/tools/logs` | Tool calls, newest first. Optional `conversationId` and `limit` |

Example:

```powershell
Invoke-RestMethod http://localhost:4000/api/v1/chat -Method Post -ContentType 'application/json' -Body '{"message":"Summarize this week.","provider":"mock"}'
```

### Tools

Add `tools` to a chat request to let the model call them:

```powershell
Invoke-RestMethod http://localhost:4000/api/v1/chat -Method Post -ContentType 'application/json' -Body '{"message":"Break down our expenses by category.","tools":{"enabled":true}}'
```

`allow` narrows the set by name, for example `"tools":{"enabled":true,"allow":["calculator"]}`. The response carries `toolCalls` with each call's arguments, status, and result. The stream adds `tool_call` and `tool_result` events between text deltas.

| Tool | Scope | Notes |
| --- | --- | --- |
| `calculator` | `compute` | `+ - * / ^`, parentheses, postfix `%`, `mod`, and functions such as `round(x, 2)` |
| `database_search` | `data:read` | Tables: `expenses`, `invoices`, `customers`, `vendors`, `employees`. Sample data for a fictional firm, rebuilt at each start |
| `web_search` | `network` | Tavily when `TAVILY_API_KEY` is set. Otherwise Wikipedia only, which has no news or prices |

`TOOL_PERMISSIONS` lists the scopes the API grants. The default is `compute,data:read,network`. Add `data:sensitive` to expose the `salary` column. Set it to `none` to grant nothing. A request cannot add a scope.

Each turn is limited to 5 model rounds that may ask for tools, 8 tool calls, 15 seconds per call, and 6000 characters per result. The settings are in `.env.example`. A turn that uses a tool makes at least two model calls, and the ledger counts each one.

Calls are logged to `data/tool-log.jsonl`. Deleting a conversation leaves its log lines in place.

### Structured output

Structured output is a `responseFormat` of `json_object` or `json_schema`, or the built-in prompt `assistant.json-brief`. If the model returns text that is not JSON, the call still completes, the tokens are billed, and the body includes `structuredError`.

Retries cover timeouts, HTTP 429, and HTTP 5xx. The provider SDKs' own retries are off so a request is not retried twice. The default timeout is 60 seconds and the default attempt count is 3. A bad request, a missing key, or a cancelled stream is not retried.

Default models:

| Provider | Model | Input / output per 1M tokens |
| --- | --- | --- |
| OpenAI | `gpt-5.4-mini` | $0.75 / $4.50 |
| Claude | `claude-haiku-5-5` | $0.10 / $0.50, higher after 100k prompt tokens |
| Mock | `mock-business-assistant` | $0.10 / $0.40 local rate |

`gpt-5.4-mini` does not accept `temperature`. Use `gpt-4.1-mini` when you need that control. Prices were taken from the provider pricing pages on 2026-12-08.

## Docker

```bash
docker compose up --build
```

The API container stores the ledger in a volume mounted at `/data`. Pass `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` in the shell or a root `.env` file. Compose reads that file for substitution.

## Tests

`packages/llm-core` covers cost math, prompt rendering, retries, the conversation ledger, history sent back to the model, invalid JSON, and the tool loop: a result returned to the model, recovery from a failed call, the step limit, and cancellation. `packages/tools-core` covers the calculator, the query builder including injection attempts and the sensitive column, permissions, argument validation, the call limit, timeouts, result truncation, and the log. `apps/llm-api` covers health, a full mock chat, streaming, prompt rendering, a missing provider key, the optional API key, and tool turns over HTTP.

The tests run against the mock provider and a stub search backend. The OpenAI and Claude tool-call adapters and the Tavily backend have not been run against the live services, because no keys are set in this repository.

## What is left for later weeks

Document retrieval, long-term memory, multi-step planning, human approval before an action, and the evaluation dashboard. All three tools only read. PostgreSQL and pgvector arrive in Week 3 and replace both the JSON conversation store and the in-memory sample ledger.
