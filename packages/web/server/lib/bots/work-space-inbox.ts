import { z } from 'zod';
import { createBotIsolatedInbox, createBotIsolatedInboxSchemas, registerBotIsolatedInboxRoutes } from './isolated-tools.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { artifactText } from './artifacts-contract.js';
import { BotServiceError } from './services/contracts.js';
import type { Application } from '../shared/http-contracts.js';

export const BOT_WORK_SPACE_INBOX_ROUTE = '/api/openchamber/bots/work-space-inbox';
const text = z.string().min(1).max(200);
const delegationParameters = z.object({
  action: z.literal('session.create').optional(),
  prompt: z.string().min(1).max(100_000),
  title: z.string().min(1).max(500).optional(),
  model: text.optional(),
  agent: text.optional(),
  variant: text.optional(),
  ownWork: z.literal(true),
  returnResult: z.literal(true).optional(),
}).strict();
const checkpointPhase = z.enum(['regression', 'fix']);
const artifactMessageId = artifactText;
export const botWorkSpaceDelegationRequestSchema = z.object({
  sessionId: text,
  callId: text,
  parameters: delegationParameters,
}).strict();
export const botWorkCheckpointToolRequestSchema = z.object({
  sessionId: text, callId: text, action: z.literal('work.checkpoint'),
  input: z.object({ phase: checkpointPhase }).strict(),
}).strict();
export const botWorkArtifactOriginToolRequestSchema = z.object({
  sessionId: text, callId: text, action: z.literal('work.artifact-origin'),
  input: z.object({ messageId: artifactMessageId }).strict(),
}).strict();
const requestSchema = botWorkSpaceDelegationRequestSchema.extend({
  parameters: z.union([delegationParameters, z.object({
    action: z.literal('work.checkpoint'), phase: checkpointPhase,
  }).strict(), z.object({
    action: z.literal('work.artifact-origin'), messageId: artifactMessageId,
  }).strict()]),
});
const schemas = createBotIsolatedInboxSchemas(requestSchema);
const matchesIdentity = (entry: { readonly id: string; readonly request: z.output<typeof requestSchema> }) =>
  entry.id === digestMutationInput({ sessionId: entry.request.sessionId, callId: entry.request.callId });

export const botWorkSpaceInboxPageSchema = schemas.pageSchema.refine((page) =>
  page.requests.every(matchesIdentity) && new Set(page.requests.map(({ id }) => id)).size === page.requests.length);
export const botWorkSpaceInboxSettlementSchema = schemas.settlementSchema.refine(matchesIdentity);
export type BotWorkSpaceInboxRequest = Readonly<z.output<typeof requestSchema>>;
export type BotWorkSpaceDelegationRequest = Readonly<z.output<typeof botWorkSpaceDelegationRequestSchema>>;
export type BotWorkSpaceInboxPending = z.output<typeof botWorkSpaceInboxPageSchema>['requests'][number];
export type BotWorkSpaceInboxSettlement = z.output<typeof botWorkSpaceInboxSettlementSchema>;

export function createBotWorkSpaceInbox(options: {
  readonly dataDir: string;
  readonly onPending: (event: { readonly sessionId: string; readonly requestId: string }) => void | Promise<void>;
}) {
  const inbox = createBotIsolatedInbox({ ...options, name: 'work-space-inbox', schemas });
  return {
    request: (request: BotWorkSpaceInboxRequest, options?: { readonly signal?: AbortSignal | undefined }) => inbox.request(request, options),
    pending: async (sessionId: string) => {
      const page = await inbox.pending(sessionId);
      return botWorkSpaceInboxPageSchema.parse({ requests: page.requests.slice(0, 100) });
    },
    settle: inbox.settle,
  };
}

export function registerBotWorkSpaceInboxRoutes(app: Application, options: {
  readonly inbox: ReturnType<typeof createBotWorkSpaceInbox>;
  readonly isInsideSpace: () => boolean;
}) {
  registerBotIsolatedInboxRoutes(app, { ...options, path: BOT_WORK_SPACE_INBOX_ROUTE });
}

export function createBotWorkSpaceInboxTransport({ fetchImpl }: {
  readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
}) {
  const pending = async (sessionId: string, signal?: AbortSignal) => {
    const capturedSessionId = text.parse(sessionId);
    const response = await fetchImpl(`http://space.invalid${BOT_WORK_SPACE_INBOX_ROUTE}?${new URLSearchParams({ sessionId: capturedSessionId })}`,
      { signal: signal ?? null });
    if (!response.ok) throw new BotServiceError('BOT_WORK_SPACE_INBOX_UNAVAILABLE', 'The captured work inbox could not be read.', 'needs-you', 502);
    const page = botWorkSpaceInboxPageSchema.parse(await response.json());
    if (page.requests.some(({ request }) => request.sessionId !== capturedSessionId)) {
      throw new BotServiceError('BOT_WORK_SPACE_INBOX_CHANGED', 'The captured work inbox names another session.');
    }
    return page;
  };
  const settle = async (raw: BotWorkSpaceInboxSettlement, signal?: AbortSignal) => {
    const settlement = botWorkSpaceInboxSettlementSchema.parse(raw);
    const response = await fetchImpl(`http://space.invalid${BOT_WORK_SPACE_INBOX_ROUTE}/settle`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(settlement), signal: signal ?? null,
    });
    if (!response.ok) throw new BotServiceError('BOT_WORK_SPACE_INBOX_UNAVAILABLE', 'The captured work settlement was not acknowledged.', 'needs-you', 502);
    return z.object({ settled: z.literal(true) }).strict().parse(await response.json());
  };
  return { pending, settle };
}
