'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  API_URL,
  api,
  readSse,
  type Catalog,
  type ChatStreamEvent,
  type Conversation,
  type ProviderId,
  type StoredMessage,
  type ToolCallRecord,
  type ToolCatalog,
  type ToolStatus,
  type UsageSummary,
} from '../lib/api';

/** A call on screen. It has no status until its result arrives. */
interface UiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status?: ToolStatus;
  summary?: string;
  content?: string;
  durationMs?: number;
}

interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
  error?: string;
  warning?: string;
  costUsd?: number;
  totalTokens?: number;
  toolCalls?: UiToolCall[];
}

const SUGGESTIONS = [
  'What is 18% of 42,500 plus 1,200?',
  'Break down our expenses by category.',
  'Which invoices are overdue?',
  'Analyze our company expenses, research three competitors, and prepare a business performance report.',
];

const TOOL_LABELS: Record<string, string> = {
  calculator: 'Calculator',
  database_search: 'Company records',
  web_search: 'Web search',
};

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export function ChatConsole() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [toolCatalog, setToolCatalog] = useState<ToolCatalog | null>(null);
  const [toolsOn, setToolsOn] = useState(true);
  const [toolsOff, setToolsOff] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [provider, setProvider] = useState<ProviderId>('mock');
  const [model, setModel] = useState('mock-business-assistant');
  const [promptId, setPromptId] = useState('');
  const [temperature, setTemperature] = useState('');
  const [company, setCompany] = useState('Northwind');
  const [audience, setAudience] = useState('the founder');
  const [decision, setDecision] = useState('where to focus this quarter');
  const [draft, setDraft] = useState('');
  const [bootError, setBootError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [nextCatalog, conversationPage, usagePage, toolPage] = await Promise.all([
          api<Catalog>('/api/v1/models'),
          api<{ conversations: Conversation[] }>('/api/v1/conversations'),
          api<{ summary: UsageSummary }>('/api/v1/usage'),
          api<ToolCatalog>('/api/v1/tools'),
        ]);
        if (cancelled) return;
        setCatalog(nextCatalog);
        setToolCatalog(toolPage);
        setConversations(conversationPage.conversations);
        setUsage(usagePage.summary);
        setProvider(nextCatalog.defaultProvider);
        setModel(nextCatalog.defaultModels[nextCatalog.defaultProvider]);
        const first = conversationPage.conversations[0];
        if (first) await openConversation(first.id, nextCatalog);
      } catch (error) {
        if (!cancelled) {
          setBootError(error instanceof Error ? error.message : 'The API is unreachable.');
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, busy]);

  const models = useMemo(
    () => catalog?.models.filter((entry) => entry.provider === provider) ?? [],
    [catalog, provider],
  );
  const selectedModel = models.find((entry) => entry.id === model) ?? models[0];
  const providerState = catalog?.providers.find((entry) => entry.id === provider);
  const tools = toolCatalog?.tools ?? [];
  const activeTools = toolsOn
    ? tools.filter((tool) => tool.permitted && !toolsOff.includes(tool.name)).map((tool) => tool.name)
    : [];

  async function openConversation(id: string, currentCatalog = catalog) {
    const page = await api<{ conversation: Conversation; messages: StoredMessage[] }>(`/api/v1/conversations/${id}`);
    setActiveId(id);
    setProvider(page.conversation.provider);
    setModel(page.conversation.model);
    if (currentCatalog && !currentCatalog.models.some((entry) => entry.id === page.conversation.model && entry.provider === page.conversation.provider)) {
      setModel(currentCatalog.defaultModels[page.conversation.provider]);
    }
    setMessages(
      page.messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        ...(message.costUsd !== undefined ? { costUsd: message.costUsd } : {}),
        ...(message.usage ? { totalTokens: message.usage.totalTokens } : {}),
        ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
      })),
    );
  }

  function toggleTool(name: string) {
    setToolsOff((current) => (current.includes(name) ? current.filter((item) => item !== name) : [...current, name]));
  }

  function chooseProvider(next: ProviderId) {
    setProvider(next);
    const fallback = catalog?.defaultModels[next];
    if (fallback) setModel(fallback);
    if (catalog && !catalog.models.some((entry) => entry.provider === next && entry.temperature)) {
      setTemperature('');
    }
  }

  async function refreshLedger(conversationId?: string) {
    const [conversationPage, usagePage] = await Promise.all([
      api<{ conversations: Conversation[] }>('/api/v1/conversations'),
      api<{ summary: UsageSummary }>('/api/v1/usage'),
    ]);
    setConversations(conversationPage.conversations);
    setUsage(usagePage.summary);
    if (conversationId) setActiveId(conversationId);
  }

  async function removeConversation(id: string) {
    await api(`/api/v1/conversations/${id}`, { method: 'DELETE' });
    const remaining = conversations.filter((conversation) => conversation.id !== id);
    setConversations(remaining);
    if (activeId === id) {
      setActiveId(null);
      setMessages([]);
      const next = remaining[0];
      if (next) await openConversation(next.id);
    }
  }

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setDraft('');
    setBusy(true);
    const userId = `local-user-${Date.now()}`;
    const assistantId = `local-assistant-${Date.now()}`;
    setMessages((current) => [
      ...current,
      { id: userId, role: 'user', content: message },
      { id: assistantId, role: 'assistant', content: '', pending: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    const variables = promptVariables(promptId, { company, audience, decision });
    let conversationId = activeId ?? undefined;

    try {
      const response = await fetch(`${API_URL}/api/v1/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          message,
          provider,
          model,
          ...(conversationId ? { conversationId } : {}),
          ...(promptId ? { promptId, variables } : {}),
          ...(temperature !== '' && selectedModel?.temperature ? { temperature: Number(temperature) } : {}),
          ...(activeTools.length > 0 ? { tools: { enabled: true, allow: activeTools } } : {}),
        }),
      });

      await readSse(response, (event) => {
        if ((event.type === 'start' || event.type === 'done') && event.conversationId) {
          conversationId = event.conversationId;
        }
        applyStreamEvent(assistantId, event);
      });
    } catch (error) {
      if (controller.signal.aborted) {
        setMessages((current) => current.filter((item) => item.id !== assistantId || item.content.trim().length > 0));
      } else {
        const detail = error instanceof Error ? error.message : 'The request failed.';
        setMessages((current) =>
          current.map((item) => (item.id === assistantId ? { ...item, pending: false, error: detail } : item)),
        );
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      setMessages((current) => current.map((item) => (item.id === assistantId ? { ...item, pending: false } : item)));
      try {
        await refreshLedger(conversationId);
      } catch {
        // The reply is already on screen. The ledger refreshes on the next successful load.
      }
    }
  }

  function applyStreamEvent(assistantId: string, event: ChatStreamEvent) {
    if (event.type === 'start' && event.conversationId) setActiveId(event.conversationId);
    if (event.type === 'delta') {
      setMessages((current) =>
        current.map((item) => (item.id === assistantId ? { ...item, content: item.content + (event.text ?? '') } : item)),
      );
    }
    if (event.type === 'tool_call' && event.id) {
      const call: UiToolCall = { id: event.id, name: event.name ?? 'tool', arguments: event.arguments ?? {} };
      setMessages((current) =>
        current.map((item) => (item.id === assistantId ? { ...item, toolCalls: [...(item.toolCalls ?? []), call] } : item)),
      );
    }
    if (event.type === 'tool_result' && event.id) {
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                toolCalls: (item.toolCalls ?? []).map((call) =>
                  call.id === event.id
                    ? {
                        ...call,
                        ...(event.status ? { status: event.status } : {}),
                        ...(event.summary !== undefined ? { summary: event.summary } : {}),
                        ...(event.content !== undefined ? { content: event.content } : {}),
                        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
                      }
                    : call,
                ),
              }
            : item,
        ),
      );
    }
    if (event.type === 'error') {
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantId ? { ...item, pending: false, error: event.message ?? 'The model request failed.' } : item,
        ),
      );
    }
    if (event.type === 'done') {
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                pending: false,
                content: event.content ?? item.content,
                ...(event.costUsd !== undefined ? { costUsd: event.costUsd } : {}),
                ...(event.usage ? { totalTokens: event.usage.totalTokens } : {}),
                ...(event.structuredError ? { warning: event.structuredError } : {}),
                ...(event.toolCalls ? { toolCalls: event.toolCalls satisfies ToolCallRecord[] } : {}),
              }
            : item,
        ),
      );
    }
  }

  if (!catalog && !bootError) {
    return (
      <main className="boot-error">
        <p className="eyebrow">Week 2 · Tool calling</p>
        <h2>Opening the operations desk…</h2>
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="boot-error">
        <p className="eyebrow">API unreachable</p>
        <h2>Start the LLM API, then refresh this page.</h2>
        <p>
          The chat looks for {API_URL}. From the repository root, run <code>npm run dev</code>. {bootError}
        </p>
      </main>
    );
  }

  return (
    <div className="desk">
      <aside className="rail">
        <div className="brand">
          <span className="eyebrow">Week 2 · Tool calling</span>
          <h1>Operations desk</h1>
          <p>An assistant that can calculate, read the company records, and search the web.</p>
        </div>
        <button
          className="new-chat"
          type="button"
          onClick={() => {
            setActiveId(null);
            setMessages([]);
            setDraft('');
            if (catalog) {
              setProvider(catalog.defaultProvider);
              setModel(catalog.defaultModels[catalog.defaultProvider]);
            }
          }}
        >
          New conversation
        </button>
        <div className="conversation-list">
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              type="button"
              className={conversation.id === activeId ? 'conversation active' : 'conversation'}
              onClick={() => void openConversation(conversation.id)}
            >
              <strong>{conversation.title}</strong>
              <span>
                {conversation.provider} · {conversation.model}
              </span>
            </button>
          ))}
        </div>
        <div className="usage-card">
          <span>
            Ledger <b>{usage ? formatUsd(usage.costUsd) : '$0.00'}</b>
          </span>
          <span>
            {usage
              ? `${usage.requests} ${usage.requests === 1 ? 'request' : 'requests'} · ${usage.totalTokens.toLocaleString()} tokens`
              : 'No usage yet'}
          </span>
          {activeId ? (
            <button className="ghost" type="button" onClick={() => void removeConversation(activeId)}>
              Delete this conversation
            </button>
          ) : null}
        </div>
      </aside>

      <main className="stage">
        <header className="bar">
          <div className="controls">
            <label>
              Provider
              <select value={provider} onChange={(event) => chooseProvider(event.target.value as ProviderId)}>
                <option value="mock">Local mock</option>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Claude</option>
              </select>
            </label>
            <label>
              Model
              <select value={model} onChange={(event) => setModel(event.target.value)}>
                {models.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Prompt
              <select
                value={promptId}
                onChange={(event) => {
                  setPromptId(event.target.value);
                  if (event.target.value !== 'assistant.json-brief' && temperature && !selectedModel?.temperature) {
                    setTemperature('');
                  }
                }}
              >
                <option value="">Conversation default</option>
                <option value="assistant.default">Operations assistant</option>
                <option value="assistant.business-analyst">Business analyst</option>
                <option value="assistant.json-brief">JSON business brief</option>
              </select>
            </label>
            {selectedModel?.temperature ? (
              <label>
                Temperature
                <select value={temperature} onChange={(event) => setTemperature(event.target.value)}>
                  <option value="">Model default</option>
                  <option value="0.2">Precise 0.2</option>
                  <option value="0.7">Balanced 0.7</option>
                </select>
              </label>
            ) : null}
          </div>
          <div className="bar-meta">
            <strong>{providerState?.configured ? 'Provider ready' : 'Key missing'}</strong>
            {selectedModel
              ? `$${selectedModel.inputPerMillion} in / $${selectedModel.outputPerMillion} out per 1M tokens`
              : 'Choose a model'}
          </div>
        </header>

        {providerState && !providerState.configured ? (
          <div className="banner">
            {provider === 'openai' ? 'Add OPENAI_API_KEY' : 'Add ANTHROPIC_API_KEY'} to the root .env file and restart the
            API. The request will fail until that key is present.
          </div>
        ) : null}
        {provider === 'mock' && providerState?.configured ? (
          <div className="banner">
            The local mock provider is answering, and its token cost uses a local rate. Add a provider key to call a live
            model.
          </div>
        ) : null}

        {tools.length > 0 ? (
          <div className="toolbelt">
            <label className="switch">
              <input type="checkbox" checked={toolsOn} onChange={(event) => setToolsOn(event.target.checked)} />
              Tools
            </label>
            {tools.map((tool) => {
              const on = toolsOn && tool.permitted && !toolsOff.includes(tool.name);
              return (
                <button
                  key={tool.name}
                  type="button"
                  className={on ? 'tool-toggle on' : 'tool-toggle'}
                  aria-pressed={on}
                  disabled={!toolsOn || !tool.permitted}
                  title={tool.permitted ? tool.description : `The API has not granted the ${tool.scope} permission.`}
                  onClick={() => toggleTool(tool.name)}
                >
                  {toolLabel(tool.name)}
                  {tool.permitted ? null : <span> · not permitted</span>}
                </button>
              );
            })}
            {toolCatalog?.limits ? (
              <span className="toolbelt-note">
                Up to {toolCatalog.limits.maxCallsPerTurn} calls per message, {Math.round(toolCatalog.limits.timeoutMs / 1000)} s each
              </span>
            ) : null}
          </div>
        ) : null}

        {promptId === 'assistant.business-analyst' || promptId === 'assistant.json-brief' ? (
          <div className="prompt-fields">
            {promptId === 'assistant.business-analyst' ? (
              <label>
                Company
                <input className="field" value={company} onChange={(event) => setCompany(event.target.value)} />
              </label>
            ) : null}
            <label>
              Audience
              <input className="field" value={audience} onChange={(event) => setAudience(event.target.value)} />
            </label>
            {promptId === 'assistant.business-analyst' ? (
              <label>
                Decision
                <input className="field" value={decision} onChange={(event) => setDecision(event.target.value)} />
              </label>
            ) : null}
          </div>
        ) : null}

        <section className="transcript" aria-live="polite">
          {messages.length === 0 ? (
            <div className="empty">
              <h2>Ask for the work. The assistant picks its tools.</h2>
              <p>
                The model decides when to use the calculator, the company records, or web search, and each call appears
                with its inputs and result. The records are sample data for a fictional services firm. Later weeks add
                documents, memory, and specialist agents.
              </p>
              <div className="chips">
                {SUGGESTIONS.map((suggestion) => (
                  <button key={suggestion} className="chip" type="button" onClick={() => void send(suggestion)}>
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((message) => <MessageView key={message.id} message={message} />)
          )}
          <div ref={bottomRef} />
        </section>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            value={draft}
            placeholder="Ask about expenses, invoices, a calculation, or something to look up."
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(draft);
              }
            }}
          />
          {busy ? (
            <button className="stop" type="button" onClick={() => abortRef.current?.abort()}>
              Stop
            </button>
          ) : (
            <button className="send" type="submit" disabled={!draft.trim()}>
              Send
            </button>
          )}
        </form>
      </main>
    </div>
  );
}

function MessageView({ message }: { message: UiMessage }) {
  const rendered = pretty(message.content);
  return (
    <article className={`bubble ${message.role}`}>
      {message.toolCalls && message.toolCalls.length > 0 ? (
        <div className="tool-calls">
          {message.toolCalls.map((call) => (
            <ToolCallView key={call.id} call={call} stopped={!message.pending} />
          ))}
        </div>
      ) : null}
      {rendered.text || message.pending || !message.toolCalls?.length ? (
        <pre className={rendered.json ? 'body json' : 'body'}>{rendered.text || (message.pending ? '…' : '')}</pre>
      ) : null}
      {message.warning ? <p className="warning">{message.warning}</p> : null}
      {message.error ? <p className="warning">{message.error}</p> : null}
      {message.costUsd !== undefined || message.totalTokens !== undefined ? (
        <p className="meta">
          {message.totalTokens !== undefined ? `${message.totalTokens.toLocaleString()} tokens` : ''}
          {message.costUsd !== undefined ? ` · ${formatUsd(message.costUsd)}` : ''}
        </p>
      ) : null}
    </article>
  );
}

const STATUS_TEXT: Record<ToolStatus, string> = {
  ok: 'Done',
  error: 'Failed',
  invalid: 'Bad input',
  denied: 'Not permitted',
  timeout: 'Timed out',
  limit: 'Over the limit',
};

function ToolCallView({ call, stopped }: { call: UiToolCall; stopped: boolean }) {
  const state = call.status ?? (stopped ? 'stopped' : 'running');
  const statusText = call.status ? STATUS_TEXT[call.status] : stopped ? 'Stopped' : 'Running…';
  return (
    <details className={`tool-call ${state}`}>
      <summary>
        <span className="tool-name">{toolLabel(call.name)}</span>
        <span className="tool-summary">{call.summary ?? compactArguments(call.arguments)}</span>
        <span className="tool-status">
          {statusText}
          {call.durationMs !== undefined ? ` · ${call.durationMs} ms` : ''}
        </span>
      </summary>
      <p className="tool-label">Input</p>
      <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
      {call.content !== undefined ? (
        <>
          <p className="tool-label">Result</p>
          <pre>{pretty(call.content).text}</pre>
        </>
      ) : null}
    </details>
  );
}

function compactArguments(args: Record<string, unknown>): string {
  const text = Object.values(args)
    .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
    .join(' · ');
  return text.length > 90 ? `${text.slice(0, 87)}...` : text;
}

function pretty(content: string): { text: string; json: boolean } {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return { text: content, json: false };
  try {
    return { text: JSON.stringify(JSON.parse(trimmed) as unknown, null, 2), json: true };
  } catch {
    return { text: content, json: false };
  }
}

function promptVariables(promptId: string, values: { company: string; audience: string; decision: string }) {
  if (promptId === 'assistant.business-analyst') return values;
  if (promptId === 'assistant.json-brief') return { audience: values.audience };
  return {};
}

function formatUsd(value: number): string {
  if (value === 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(4)}`;
}
