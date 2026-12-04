import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { isVSCodeRuntime } from '@/lib/desktop';
import { getBotsRuntime } from '@/lib/botsRuntime';
import { BotsApiError } from '@/lib/botsApi';
import { botDefinitionSchema } from './config';

const identity = z.object({
  id: z.string().min(1), revision: z.number().int().positive(), label: z.string().min(1),
  kind: z.enum(['github-account', 'github-app', 'jira-account', 'jira-service', 'jira-oauth', 'discord-app']),
});
const reviewSchema = z.object({
  kind: z.literal('review'),
  reviewId: z.string().uuid(), expectedRevision: z.number().int().nonnegative(), definition: botDefinitionSchema,
  proposal: z.object({
    id: z.string().uuid(), sessionId: z.string().min(1), callId: z.string().min(1),
    projects: z.array(z.object({ id: z.string(), path: z.string(), label: z.string(), access: z.enum(['read', 'pr', 'merge']) })),
    identities: z.array(identity),
  }),
});
export type BotSetupReview = z.infer<typeof reviewSchema>;
type BotSetupOrigin = { readonly proposalId: string; readonly sessionId: string; readonly callId: string };
type BotSetupRequest = BotSetupOrigin | { readonly reviewId: string };
const failureSchema = z.object({ code: z.string() });
async function request<T>(action: 'review' | 'create', body: BotSetupRequest, schema: z.ZodType<T>): Promise<T> {
  if (isVSCodeRuntime()) throw new BotsApiError(501, 'bots_unsupported');
  const runtime = getBotsRuntime();
  const response = await runtimeFetch(`/api/bots/setup/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: runtime.signal,
  });
  const payload: unknown = await response.json();
  if (!response.ok) {
    const failure = failureSchema.safeParse(payload);
    const code = failure.success ? failure.data.code : 'BOT_SETUP_UNAVAILABLE';
    throw new BotsApiError(response.status, code === 'BOT_DEFINITIONS_CHANGED' ? 'BOT_SETUP_DEFINITIONS_CHANGED' : code);
  }
  const parsed = schema.parse(payload);
  runtime.signal.throwIfAborted();
  return parsed;
}
export const reviewBotSetup = (origin: BotSetupOrigin) => request('review', origin, z.discriminatedUnion('kind', [
  reviewSchema, z.object({ kind: z.literal('created'), bot: botDefinitionSchema }),
]));
export const createBotFromSetup = (reviewId: string) => request('create', { reviewId },
  z.object({ bot: botDefinitionSchema, revision: z.number().int().nonnegative() }));
