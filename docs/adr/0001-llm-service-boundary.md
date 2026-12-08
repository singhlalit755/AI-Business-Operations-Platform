# ADR 0001: LLM platform as its own service

## Status

Accepted for Week 1.

## Decision

The repository is one git project with separate modules:

- `packages/llm-core` holds providers, prompts, streaming, conversation history, structured output, cost calculation, and retries.
- `apps/llm-api` is the HTTP boundary in front of that core.
- `apps/web` is the Next.js desk. It talks to the API over HTTP and does not import the core.

Later weeks add further apps (`tools`, `rag`, `memory`, `agents`) behind the same pattern. A module moves to its own process by deploying its `apps/*` package and keeping `llm-core` as a library, or by copying the HTTP contract. Week 1 stores conversations in a JSON file behind `PlatformStore`. PostgreSQL replaces that store in a later week without changing the routes.

The API calls provider SDKs directly. Orchestration frameworks wait until a workflow needs them.

## Consequences

Local development runs two processes: the API on port 4000 and the web app on port 3000. Provider keys stay on the API. The browser only receives model output, token counts, and cost.
