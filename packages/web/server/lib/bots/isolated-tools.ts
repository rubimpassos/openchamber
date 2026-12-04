import express from 'express';
import type { Application, RequestHandler, Response } from '../shared/http-contracts.js';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { BotServiceError } from './services/contracts.js';
import { BOT_TOOL_ACTIONS } from './tool.js';

const text = z.string().min(1).max(200);
const requestSchema = z.object({ sessionId: text, callId: text,
  action: z.enum(BOT_TOOL_ACTIONS.filter((entry) => entry.action !== 'work.checkpoint').map((entry) => entry.action)), input: z.json() }).strict();
const replySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.json() }).strict(),
  z.object({ ok: z.literal(false), error: z.object({ code: text, status: z.number().int().min(400).max(599), state: z.enum(['needs-you', 'outcome-unknown', 'failed', 'refused']) }).strict() }).strict(),
]);
type CallIdentity = { readonly sessionId: string; readonly callId: string };

export function createBotIsolatedInboxSchemas<Call extends CallIdentity>(schema: z.ZodType<Call>) {
  const pendingSchema = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), request: schema }).strict();
  return {
    requestSchema: schema,
    pageSchema: z.object({ requests: z.array(pendingSchema).max(100) }).strict(),
    settlementSchema: pendingSchema.extend({ reply: replySchema }).strict(),
    recordSchema: z.discriminatedUnion('state', [
      pendingSchema.extend({ state: z.literal('pending') }).strict(),
      pendingSchema.extend({ state: z.literal('settled'), reply: replySchema }).strict(),
    ]),
    receiptSchema: z.discriminatedUnion('state', [
      pendingSchema.extend({ state: z.literal('dispatching') }).strict(),
      pendingSchema.extend({ state: z.literal('settled'), reply: replySchema }).strict(),
    ]),
  };
}
const toolSchemas = createBotIsolatedInboxSchemas(requestSchema);
export const isolatedBotToolPageSchema = toolSchemas.pageSchema;
export const isolatedBotToolReceiptSchema = toolSchemas.receiptSchema;
type ToolReply = z.output<typeof replySchema>;
type InboxOptions = {
  readonly dataDir: string;
  readonly onPending: (event: { readonly sessionId: string; readonly requestId: string }) => void | Promise<void>;
};
const keyFor = ({ sessionId, callId }: CallIdentity) => ({ sessionId, callId });

export function createBotIsolatedToolInbox({ dataDir, onPending }: InboxOptions) {
  return createBotIsolatedInbox({ dataDir, onPending, name: 'isolated-tool-inbox', schemas: toolSchemas });
}

export function createBotIsolatedInbox<Call extends CallIdentity>({ dataDir, onPending, name, schemas }: InboxOptions & {
  readonly name: string;
  readonly schemas: ReturnType<typeof createBotIsolatedInboxSchemas<Call>>;
}) {
  if (!(onPending instanceof Function)) throw new TypeError('The child tool inbox requires a session-event wake owner');
  const records = createBotAdapterState({ dataDir, name, schema: schemas.recordSchema });
  const waiters = new Map<string, Set<(reply: ToolReply) => void>>();
  const request = async (raw: unknown, { signal }: { readonly signal?: AbortSignal | undefined } = {}) => {
    signal?.throwIfAborted();
    const parsed = schemas.requestSchema.parse(raw); const key = keyFor(parsed); const id = digestMutationInput(key);
    const saved = await records.own(key, async () => {
      const previous = await records.read(key);
      if (previous && digestMutationInput(previous.request) !== digestMutationInput(parsed)) throw new BotServiceError('BOT_ISOLATED_TOOL_CHANGED', 'A child tool call changed its captured input.');
      return previous ?? records.write(key, { id, request: parsed, state: 'pending' });
    });
    const unwrap = (reply: ToolReply) => {
      if (!reply.ok) throw new BotServiceError(reply.error.code, 'The isolated bot operation needs host attention.', reply.error.state, reply.error.status);
      return reply.result;
    };
    if (saved.state === 'settled') return unwrap(saved.reply);
    const { promise: settled, resolve: wake, reject } = Promise.withResolvers<ToolReply>();
    const abort = () => reject(signal?.reason);
    {
      signal?.addEventListener('abort', abort, { once: true });
      const group = waiters.get(id) ?? new Set(); group.add(wake); waiters.set(id, group);
      if (signal?.aborted) abort();
    }
    try {
      await Promise.race([Promise.resolve(onPending({ sessionId: parsed.sessionId, requestId: id })), settled]);
      const latest = await records.read(key);
      if (latest === null) throw new TypeError("Cannot read properties of null (reading 'state')");
      if (latest.state === 'settled') return unwrap(latest.reply);
      return unwrap(await settled);
    } finally {
      signal?.removeEventListener('abort', abort);
      const group = waiters.get(id); group?.delete(wake); if (!group?.size) waiters.delete(id);
    }
  };
  const pending = async (sessionId: string) => ({ requests: (await records.list()).filter((entry) => entry.state === 'pending' && entry.request.sessionId === text.parse(sessionId)).map(({ id, request }) => ({ id, request })) });
  const settle = async <Input>(raw: Input) => {
    const value = schemas.settlementSchema.parse(raw); const key = keyFor(value.request);
    if (digestMutationInput(key) !== value.id) throw new BotServiceError('BOT_ISOLATED_TOOL_CHANGED', 'The child tool receipt names another request.');
    await records.own(key, async () => {
      const previous = await records.read(key);
      if (!previous || digestMutationInput(previous.request) !== digestMutationInput(value.request)
        || previous.state === 'settled' && digestMutationInput(previous.reply) !== digestMutationInput(value.reply)) throw new BotServiceError('BOT_ISOLATED_TOOL_CHANGED', 'The child tool receipt differs from its durable request.');
      if (previous.state === 'pending') await records.write(key, { ...previous, state: 'settled', reply: value.reply });
    });
    for (const wake of waiters.get(value.id) ?? []) wake(value.reply);
    return { settled: true };
  };
  return { request, pending, settle };
}

export function registerBotIsolatedToolRoutes(app: Application, { inbox, isInsideSpace }: {
  readonly inbox: ReturnType<typeof createBotIsolatedToolInbox>;
  readonly isInsideSpace: () => boolean;
}) {
  registerBotIsolatedInboxRoutes(app, { inbox, isInsideSpace, path: '/api/openchamber/bots/isolated-tools' });
}

export function registerBotIsolatedInboxRoutes(app: Application, { inbox, isInsideSpace, path }: {
  readonly inbox: Pick<ReturnType<typeof createBotIsolatedInbox>, 'pending' | 'settle'>;
  readonly isInsideSpace: () => boolean;
  readonly path: string;
}) {
  if (!(isInsideSpace instanceof Function)) throw new TypeError('Child tool routes require the server-owned space boundary');
  const allowed: RequestHandler = (_req, res, next) => isInsideSpace() ? next() : res.status(403).json({ code: 'BOT_ISOLATED_CHILD_REQUIRED' });
  const failure = (res: Response, error: BotServiceError | null) =>
    res.status(error?.status ?? 400).json({ code: error?.code ?? 'BOT_ISOLATED_TOOL_INVALID' });
  app.get(path, allowed, async (req, res) => {
    try { res.json(await inbox.pending(text.parse(req.query.sessionId))); }
    catch (error) { failure(res, error instanceof BotServiceError ? error : null); }
  });
  app.post(`${path}/settle`, allowed, express.json({ limit: '1mb' }), async (req, res) => {
    try { res.json(await inbox.settle(req.body)); }
    catch (error) { failure(res, error instanceof BotServiceError ? error : null); }
  });
}
