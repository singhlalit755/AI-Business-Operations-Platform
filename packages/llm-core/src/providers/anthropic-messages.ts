import type { ChatMessage } from '../types.js';

export type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface AnthropicDialog {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicBlock[] }>;
}

/**
 * Claude takes the system prompt separately and expects alternating user/assistant
 * turns. Tool results travel as blocks inside a user turn, and every result for one
 * assistant turn must sit in the same user message, so consecutive turns of one
 * role are merged.
 */
export function toAnthropicMessages(messages: ChatMessage[]): AnthropicDialog {
  const systemParts: string[] = [];
  const dialog: AnthropicDialog['messages'] = [];

  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim()) systemParts.push(message.content);
      continue;
    }

    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const content = contentOf(message);
    const previous = dialog.at(-1);
    if (previous && previous.role === role) {
      previous.content = merge(previous.content, content);
    } else {
      dialog.push({ role, content });
    }
  }

  if (dialog[0]?.role === 'assistant') {
    dialog.unshift({ role: 'user', content: 'Continue the conversation.' });
  }
  if (dialog.length === 0) {
    dialog.push({ role: 'user', content: 'Hello.' });
  }

  const dialogResult: AnthropicDialog = { messages: dialog };
  if (systemParts.length > 0) dialogResult.system = systemParts.join('\n\n');
  return dialogResult;
}

function contentOf(message: ChatMessage): string | AnthropicBlock[] {
  if (message.role === 'tool') {
    return [
      {
        type: 'tool_result',
        tool_use_id: message.toolCallId ?? '',
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      },
    ];
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return [
      ...toBlocks(message.content),
      ...message.toolCalls.map((call) => ({
        type: 'tool_use' as const,
        id: call.id,
        name: call.name,
        input: call.arguments,
      })),
    ];
  }
  return message.content;
}

function merge(left: string | AnthropicBlock[], right: string | AnthropicBlock[]): string | AnthropicBlock[] {
  if (typeof left === 'string' && typeof right === 'string') return `${left}\n\n${right}`;
  return [...toBlocks(left), ...toBlocks(right)];
}

/** Claude rejects an empty text block, so blank text is dropped. */
function toBlocks(content: string | AnthropicBlock[]): AnthropicBlock[] {
  if (typeof content !== 'string') return content;
  return content.trim() ? [{ type: 'text', text: content }] : [];
}
