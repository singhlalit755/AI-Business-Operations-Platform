import type { PromptTemplate, ResponseFormat } from '../types.js';

export const BUSINESS_BRIEF_FORMAT: ResponseFormat = {
  type: 'json_schema',
  name: 'business_brief',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string', description: 'Two or three sentence performance summary.' },
      keyPoints: { type: 'array', items: { type: 'string' } },
      risks: { type: 'array', items: { type: 'string' } },
      nextActions: { type: 'array', items: { type: 'string' } },
    },
    required: ['summary', 'keyPoints', 'risks', 'nextActions'],
  },
};

export const BUILTIN_PROMPTS: PromptTemplate[] = [
  {
    id: 'assistant.default',
    name: 'Operations assistant',
    description: 'General business assistant used when a conversation has no custom system prompt.',
    version: '1.0.0',
    template:
      'You are a precise business operations assistant. Answer clearly, state assumptions, and prefer concrete next actions over general advice.',
    variables: [],
    builtin: true,
  },
  {
    id: 'assistant.business-analyst',
    name: 'Business analyst',
    description: 'Frames an answer for a named company, audience, and decision.',
    version: '1.0.0',
    template: `You are the business analyst for {{company}}.
Write for {{audience}}. The decision they need to make is: {{decision}}.
Separate facts from assumptions. End with the smallest next step that would change the decision.`,
    variables: ['company', 'audience', 'decision'],
    builtin: true,
  },
  {
    id: 'assistant.json-brief',
    name: 'JSON business brief',
    description: 'Returns a business brief as JSON with summary, key points, risks, and next actions.',
    version: '1.0.0',
    template: `You prepare internal business briefs as JSON.
Include only claims supported by the conversation. If a figure was not provided, say that it is unknown instead of inventing it.
The brief is for {{audience}}.`,
    variables: ['audience'],
    responseFormat: BUSINESS_BRIEF_FORMAT,
    builtin: true,
  },
];
