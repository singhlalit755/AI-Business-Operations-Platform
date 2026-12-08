import { z } from 'zod';

const providerId = z.enum(['openai', 'anthropic', 'mock']);

const responseFormat = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text') }),
  z.object({ type: z.literal('json_object') }),
  z.object({
    type: z.literal('json_schema'),
    name: z.string().trim().min(1).max(64),
    schema: z.record(z.string(), z.unknown()),
    strict: z.boolean().optional(),
  }),
]);

export const chatSchema = z.object({
  conversationId: z.string().trim().min(1).optional(),
  message: z.string().trim().min(1).max(100_000),
  provider: providerId.optional(),
  model: z.string().trim().min(1).max(120).optional(),
  promptId: z.string().trim().min(1).max(120).optional(),
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  systemPrompt: z.string().max(20_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).max(128_000).optional(),
  responseFormat: responseFormat.optional(),
  tools: z
    .object({
      enabled: z.boolean(),
      allow: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    })
    .optional(),
});

export const toolLogQuerySchema = z.object({
  conversationId: z.string().trim().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  provider: providerId.optional(),
  model: z.string().trim().min(1).max(120).optional(),
  systemPrompt: z.string().max(20_000).optional(),
});

export const savePromptSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  template: z.string().trim().min(1).max(20_000),
});

export const renderPromptSchema = z.object({
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
});
