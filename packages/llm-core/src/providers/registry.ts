import { LLMError } from '../errors.js';
import type { ProviderId } from '../types.js';
import type { LLMProvider } from './types.js';

const SETUP_HINT: Record<ProviderId, string> = {
  openai: 'OpenAI is not configured. Set OPENAI_API_KEY and restart the API.',
  anthropic: 'Claude is not configured. Set ANTHROPIC_API_KEY and restart the API.',
  mock: 'The mock provider is unavailable.',
};

export class ProviderRegistry {
  constructor(private readonly providers: LLMProvider[]) {}

  list(): Array<{ id: ProviderId; configured: boolean }> {
    return this.providers.map((provider) => ({ id: provider.id, configured: provider.configured }));
  }

  get(id: ProviderId): LLMProvider | undefined {
    return this.providers.find((provider) => provider.id === id);
  }

  require(id: ProviderId): LLMProvider {
    const provider = this.get(id);
    if (!provider) throw new LLMError(`Unknown provider "${id}".`, 'NOT_FOUND', 404, false);
    if (!provider.configured) throw new LLMError(SETUP_HINT[id], 'NOT_CONFIGURED', 503, false, id);
    return provider;
  }
}
