import { describe, expect, it } from 'vitest';
import { toAnthropicMessages } from './anthropic-messages.js';

describe('toAnthropicMessages', () => {
  it('lifts system messages out of the dialog and merges consecutive roles', () => {
    const mapped = toAnthropicMessages([
      { role: 'system', content: 'Be precise.' },
      { role: 'system', content: 'Use JSON.' },
      { role: 'user', content: 'First' },
      { role: 'user', content: 'Second' },
      { role: 'assistant', content: 'Noted.' },
    ]);

    expect(mapped.system).toBe('Be precise.\n\nUse JSON.');
    expect(mapped.messages).toEqual([
      { role: 'user', content: 'First\n\nSecond' },
      { role: 'assistant', content: 'Noted.' },
    ]);
  });

  it('starts the dialog with a user turn when history begins with the assistant', () => {
    const mapped = toAnthropicMessages([{ role: 'assistant', content: 'I already replied.' }]);
    expect(mapped.messages[0]?.role).toBe('user');
    expect(mapped.messages[1]?.content).toBe('I already replied.');
  });
});
