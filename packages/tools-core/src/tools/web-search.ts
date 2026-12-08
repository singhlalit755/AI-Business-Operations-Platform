import { ToolError, type ToolSpec } from '../types.js';

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchBackend {
  readonly name: string;
  search(query: string, limit: number, signal: AbortSignal): Promise<SearchHit[]>;
}

/** Full web search. Needs TAVILY_API_KEY. */
export class TavilyBackend implements SearchBackend {
  readonly name = 'tavily';

  constructor(private readonly apiKey: string) {}

  async search(query: string, limit: number, signal: AbortSignal): Promise<SearchHit[]> {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ query, max_results: limit }),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ToolError('Web search rejected the API key. Check TAVILY_API_KEY.');
    }
    if (!response.ok) throw new ToolError(`Web search returned HTTP ${response.status}.`);
    const body = (await response.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
    return (body.results ?? [])
      .filter((item) => item.url)
      .slice(0, limit)
      .map((item) => ({ title: item.title ?? item.url ?? '', url: item.url ?? '', snippet: clip(item.content ?? '') }));
  }
}

/**
 * Keyless fallback so the tool works before a search key is added. It searches
 * Wikipedia only, which is enough for background facts and not for news or prices.
 */
export class WikipediaBackend implements SearchBackend {
  readonly name = 'wikipedia';

  async search(query: string, limit: number, signal: AbortSignal): Promise<SearchHit[]> {
    const url = new URL('https://en.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch: query,
      srlimit: String(limit),
      format: 'json',
      utf8: '1',
    }).toString();
    const response = await fetch(url, {
      signal,
      headers: { 'User-Agent': 'aibop-tools/0.1 (web search tool)' },
    });
    if (!response.ok) throw new ToolError(`Wikipedia search returned HTTP ${response.status}.`);
    const body = (await response.json()) as {
      query?: { search?: Array<{ title?: string; pageid?: number; snippet?: string }> };
    };
    return (body.query?.search ?? []).slice(0, limit).map((item) => ({
      title: item.title ?? '',
      url: `https://en.wikipedia.org/?curid=${item.pageid ?? ''}`,
      snippet: clip(stripHtml(item.snippet ?? '')),
    }));
  }
}

export function stripHtml(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 500 ? `${clean.slice(0, 497)}...` : clean;
}

export function webSearchTool(backend: SearchBackend): ToolSpec {
  const coverage =
    backend.name === 'wikipedia'
      ? 'This deployment searches Wikipedia only, so it covers background facts and not news, prices, or company filings.'
      : 'Results come from the live web.';
  return {
    name: 'web_search',
    scope: 'network',
    description:
      'Search for public information you do not already know or that may have changed, such as a competitor, a market, or a regulation. ' +
      `${coverage} Returns titles, URLs, and snippets. Cite the URLs you rely on. ` +
      'Do not use it for the company\'s own records; use database_search for those.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 300, description: 'Search terms, as you would type them into a search engine.' },
        maxResults: { type: 'integer', minimum: 1, maximum: 8, description: 'How many results to return. Default 5.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async run(args, context) {
      const query = String(args.query).trim();
      const limit = typeof args.maxResults === 'number' ? args.maxResults : 5;
      let hits: SearchHit[];
      try {
        hits = await backend.search(query, limit, context.signal);
      } catch (error) {
        if (error instanceof ToolError) throw error;
        if (context.signal.aborted) throw error;
        throw new ToolError('Web search could not be reached. Answer from what you know and say the search failed.');
      }
      return {
        content: JSON.stringify({ query, source: backend.name, results: hits }),
        summary: `${hits.length} ${hits.length === 1 ? 'result' : 'results'} from ${backend.name} for "${query}"`,
      };
    },
  };
}
