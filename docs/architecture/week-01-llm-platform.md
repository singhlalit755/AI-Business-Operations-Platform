# Week 1 — LLM API platform

A chatbot with a reusable model layer: OpenAI, Claude, and a local mock provider. The same service handles prompts, streaming, conversation history, JSON output, usage cost, timeouts, and retries.

```mermaid
flowchart LR
  Web["Next.js desk"] -->|HTTP / SSE| Api["llm-api"]
  Api --> Core["llm-core"]
  Core --> OpenAI["OpenAI"]
  Core --> Claude["Claude"]
  Core --> Mock["Mock provider"]
  Core --> Store["JSON ledger"]
```

## Request path

1. The desk sends the user message, provider, model, and optional prompt id.
2. The API validates the body.
3. `ChatService` loads or creates a conversation, renders the prompt template, and trims history.
4. `withRetry` calls the provider with a timeout. Rate limits, timeouts, and 5xx responses are retried. Invalid requests are not.
5. Token deltas stream to the browser as server-sent events.
6. The assistant message and a usage record are saved. Cost uses the public list price for the model id.

## Boundaries

| Module | Responsibility |
| --- | --- |
| `packages/llm-core` | Provider adapters, prompts, store, cost, retries |
| `apps/llm-api` | HTTP, auth gate, CORS, SSE |
| `apps/web` | Conversation desk |

The mock provider is configured whenever the process is up. OpenAI and Claude report `configured: false` until their keys are present.

Prices were copied from the OpenAI and Anthropic pricing pages on 2026-12-08. Unknown model ids are billed at an estimate and flagged `estimated: true`. Cache writes are estimated at 1.25× the input rate. Cached reads use the published cached-input rate when the provider reports them.
