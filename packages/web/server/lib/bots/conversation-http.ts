import express from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RequestHandler } from '../shared/http-contracts.js';
import type { BotsRuntime } from './runtime.js';
import { runtimeError } from './runtime/errors.js';
import { registerMessageQueueRoutes } from '../message-queue/runtime.js';
import type { createMessageQueueRuntime } from '../message-queue/runtime.js';
import type { createBotWorkSessions } from './work-sessions.js';
import { isDirectoryOfSpace, requestedDirectories, spaceRouteOf } from '../spaces/dispatcher.js';
import type { createBotWorkQueue, createBotWorkQueues } from './work-queue.js';
import type { createAgentBotNativeWorkAdmission } from '../agent-server/bot-service-native-work-admission.js';
import { createBotWorkGoalHttp } from './work-goal-http.js';
import type { createBotWorkGoalQueues } from './work-queue-goals.js';

const fields = z.object({ id: z.string().optional(), text: z.string().optional() }).passthrough();
const failure = z.object({ code: z.string(), status: z.number().optional(), statusCode: z.number().optional() });
type Owner = Pick<BotsRuntime, 'isConversationSession' | 'dispatchConversationNative' | 'stopConversationSession'>;
type Options = { readonly runtime: Owner; readonly assertStarted: () => void;
  readonly admitMainSession?: (sessionId: string, options?: { readonly refreshPurpose?: boolean }) => Promise<{ readonly directory: string } | null>;
  readonly renameMainSession?: (sessionId: string, input: { readonly directory: string; readonly title: string }) => Promise<Response | null>;
  readonly admitWorkSession?: ReturnType<typeof createBotWorkSessions>['admitNative'];
  readonly admitDirectWorkSession?: ReturnType<typeof createBotWorkSessions>['admitNative'];
  readonly admitAgentWorkSession?: ReturnType<typeof createAgentBotNativeWorkAdmission>['admit'];
  readonly readWorkSession?: ReturnType<typeof createBotWorkSessions>['read'];
  readonly getSpaceArchive?: (() => { sessionDirectory(spaceId: string, sessionId: string): string | null } | null) | undefined;
  readonly workQueues?: ReturnType<typeof createBotWorkQueues> | undefined;
  readonly workGoals?: ReturnType<typeof createBotWorkGoalQueues> | null | undefined;
  readonly readQueueSpace?: ReturnType<typeof createBotWorkSessions>['readQueueSpace'] | undefined;
  readonly ownsRunningWorker?: (sessionId: string) => boolean;
  readonly queue?: ReturnType<typeof createMessageQueueRuntime> | null | undefined };

const childQueueSchema = z.object({
  revision: z.number().int().nonnegative(),
  sessions: z.array(z.object({
    sessionId: z.string().min(1), directory: z.string().min(1), items: z.array(z.json()),
    sendingId: z.string().nullable(),
  }).catchall(z.json())),
});

export function createBotConversationHttpGuard({ runtime, assertStarted, ownsRunningWorker, queue, admitWorkSession, admitDirectWorkSession, admitAgentWorkSession, readWorkSession, getSpaceArchive, workQueues, workGoals, readQueueSpace, admitMainSession, renameMainSession }: Options): RequestHandler {
  const json = express.json({ limit: '4mb' });
  const queueJson = express.json({ limit: '40mb' });
  const queueRoutes = express.Router();
  queueRoutes.use(express.json({ limit: '40mb' }));
  if (queue) registerMessageQueueRoutes(queueRoutes, queue);
  const readWorkSnapshot = async (owner: Awaited<ReturnType<typeof createBotWorkQueue>>) => {
    if (!readQueueSpace) throw runtimeError('BOT_WORK_PLACEMENT_UNAVAILABLE', 503);
    const space = await readQueueSpace(owner.capture);
    const response = await space.fetchInCapturedSpace('http://space.invalid/api/message-queue');
    const parsed = childQueueSchema.safeParse(await response.json());
    if (!parsed.success) throw runtimeError('BOT_WORK_QUEUE_SNAPSHOT_INVALID', 502);
    const native = parsed.data;
    const sessions = [];
    for (const session of native.sessions) {
      if (!isDirectoryOfSpace(session.directory, owner.capture.spaceId)) throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 409);
      if (await readWorkSession?.(session.sessionId)) {
        if (session.items.length || session.sendingId) throw runtimeError('BOT_WORK_QUEUE_CHILD_OWNED', 409);
      } else sessions.push(session);
    }
    const snapshot = owner.snapshot();
    await Promise.all(snapshot.sessions.map((session) => owner.sessionSnapshot(session.sessionId)));
    return { ...native, sessions, work: snapshot };
  };
  const ordinary: RequestHandler = async (req, res, next) => {
    const url = new URL(req.originalUrl || req.url, 'http://localhost');
    const route = spaceRouteOf(req, url);
    const pathname = route?.path ?? url.pathname;
    const queueMatch = /^\/api\/message-queue\/sessions\/([^/]+)(\/.*)?$/i.exec(pathname);
    const match = queueMatch ?? /^\/api\/(?:(?:experimental\/)?session|openchamber\/sessions)\/([^/]+)(\/.*)?$/i.exec(pathname);
    try {
      if (workQueues && route && req.method === 'GET' && pathname.toLowerCase() === '/api/message-queue') {
        const owner = await workQueues.forSpace(route.spaceId);
        if (owner) {
          assertStarted();
          if (requestedDirectories(req, url).some((directory) => directory !== owner.capture.directory)) throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 403);
          return res.json(await readWorkSnapshot(owner));
        }
      }
      if (!match?.[1]) return next();
      const sessionId = decodeURIComponent(match[1]);
      const suffix = (match[2] ?? '').toLowerCase();
      const binding = await readWorkSession?.(sessionId);
      if (binding?.space && !route && (req.method === 'GET' || req.method === 'HEAD')
        && /^\/api\/session\/[^/]+(?:\/message(?:\/[^/]+)?)?$/i.test(pathname)) {
        const directory = getSpaceArchive?.()?.sessionDirectory(binding.space.spaceId, sessionId);
        if (directory && requestedDirectories(req, url).every((candidate) => candidate === directory)) return next();
      }
      if (binding && (route?.spaceId ?? null) !== (binding.space?.spaceId ?? null)) throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 403);
      if (binding?.space && queueMatch && workQueues) {
        assertStarted();
        const owner = await workQueues.forSession(sessionId);
        if (requestedDirectories(req, url).some((directory) => directory !== owner.capture.directory)) throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 403);
        const provenance = { queueOwner: 'bot-work' as const, spaceId: owner.capture.spaceId };
        if (req.method === 'GET' && suffix === '') return res.json({ ...await owner.readSession(sessionId), ...provenance });
        await new Promise<void>((resolve, reject) => queueJson(req, res, (error) => error ? reject(error) : resolve()));
        let result;
        switch (`${req.method} ${suffix}`) {
          case 'POST /items': {
            const body = z.object({ directory: z.string(), item: z.unknown() }).parse(req.body);
            result = await owner.enqueue(sessionId, body.directory, body.item); break;
          }
          case 'PUT /order': result = await owner.reorder(sessionId, z.object({ itemIds: z.array(z.string()) }).parse(req.body).itemIds); break;
          case 'POST /take': result = await owner.takeAll(sessionId); break;
          case 'DELETE ': result = await owner.clear(sessionId); break;
          default: {
            const item = /^\/items\/([^/]+)(\/take)?$/.exec(match[2] ?? '');
            if (!item?.[1]) return res.status(404).json({ code: 'BOT_WORK_QUEUE_ROUTE_UNKNOWN' });
            const itemId = decodeURIComponent(item[1]);
            if (req.method === 'DELETE' && !item[2]) result = await owner.remove(sessionId, itemId);
            else if (req.method === 'POST' && item[2] === '/take') result = await owner.take(sessionId, itemId);
            else return res.status(404).json({ code: 'BOT_WORK_QUEUE_ROUTE_UNKNOWN' });
          }
        }
        return res.json({ ...result, ...provenance });
      }
      if (req.method === 'GET' || req.method === 'HEAD') return next();
      if (binding?.agent) {
        assertStarted();
        if (requestedDirectories(req, url).some((directory) => directory !== binding.directory)) {
          throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 403);
        }
        if (queueMatch || req.method !== 'POST' || !/^\/api\/session\//i.test(pathname)
          || !['/prompt', '/command', '/synthetic', '/model', '/agent', '/interrupt', '/view'].includes(suffix)) {
          throw runtimeError('BOT_WORKER_CONTROL_OWNED', 403);
        }
        if (!admitAgentWorkSession) throw runtimeError('BOT_WORK_PLACEMENT_UNAVAILABLE', 503);
        await admitAgentWorkSession({ sessionId, directory: binding.directory });
        return next();
      }
      const main = await admitMainSession?.(sessionId, {
        refreshPurpose: req.method === 'POST' && ['/prompt', '/command', '/synthetic'].includes(suffix),
      });
      if (main) {
        assertStarted();
        if (route || requestedDirectories(req, url).some((directory) => directory !== main.directory)) {
          throw runtimeError('BOT_MAIN_SCOPE_MISMATCH', 403);
        }
        if (!queueMatch && req.method === 'PATCH' && suffix === '' && /^\/api\/session\//i.test(pathname)) {
          if (!renameMainSession) throw runtimeError('BOT_MAIN_CONTROL_UNAVAILABLE', 403);
          await new Promise<void>((resolve, reject) => json(req, res, (error) => error ? reject(error) : resolve()));
          const payload = z.object({ title: z.unknown() }).strict().safeParse(req.body);
          if (!payload.success || !Object.hasOwn(payload.data, 'title')) throw runtimeError('BOT_MAIN_CONTROL_UNAVAILABLE', 403);
          const title = z.string().parse(payload.data.title);
          const response = await renameMainSession(sessionId, { directory: main.directory, title });
          if (!response) throw runtimeError('BOT_MAIN_CONTROL_UNAVAILABLE', 403);
          const contentType = response.headers.get('content-type');
          if (contentType) res.setHeader('content-type', contentType);
          return res.status(response.status).send(await response.text());
        }
        if (queueMatch || req.method !== 'POST' || !/^\/api\/session\//i.test(pathname)
          || !['/prompt', '/command', '/synthetic', '/model', '/agent', '/interrupt', '/view'].includes(suffix)) {
          throw runtimeError('BOT_MAIN_CONTROL_UNAVAILABLE', 403);
        }
        return next();
      }
      if (ownsRunningWorker?.(sessionId)) throw runtimeError('BOT_WORKER_CONTROL_OWNED', 403);
      if (!queueMatch && (suffix === '/move' || suffix === '' && req.method === 'PATCH' || suffix.startsWith('/metadata'))) {
        if (binding && (suffix === '/move' || binding.role === 'auxiliary')) throw runtimeError('BOT_WORKER_CONTROL_OWNED', 403);
      }
      const encodedDirectory = req.get('x-opencode-directory');
      const directory = encodedDirectory === undefined ? url.searchParams.get('location[directory]') ?? url.searchParams.get('directory') ?? undefined
        : decodeURIComponent(encodedDirectory);
      if (binding?.space && queueMatch) throw runtimeError('BOT_WORK_PLACEMENT_UNAVAILABLE', 501);
      if (binding?.space && !queueMatch && req.method === 'POST' && /^\/api\/session\//i.test(pathname)
        && ['/prompt', '/command', '/synthetic', '/model', '/agent', '/view'].includes(suffix) && admitDirectWorkSession) {
        if (requestedDirectories(req, url).some((candidate) => candidate !== binding.directory)) throw runtimeError('BOT_WORK_SCOPE_MISMATCH', 403);
        if (await admitDirectWorkSession({ sessionId, directory })) return next();
      }
      if (!queueMatch && req.method === 'POST' && suffix !== '/interrupt'
        && await admitWorkSession?.({ sessionId, directory })) return next();
      if (!await runtime.isConversationSession(sessionId)) return next();
      assertStarted();
      if (queueMatch) {
        if (!queue) throw runtimeError('BOT_CONVERSATION_QUEUE_UNAVAILABLE', 503);
        return queueRoutes(req, res, next);
      }
      if (suffix === '/interrupt' && req.method === 'POST') return res.json(await runtime.stopConversationSession(sessionId));
      if (!['/prompt', '/command', '/synthetic', '/model', '/agent'].includes(suffix) || req.method !== 'POST') {
        throw runtimeError('BOT_CONVERSATION_CONTROL_OWNED', 403);
      }
      await new Promise<void>((resolve, reject) => json(req, res, (error) => error ? reject(error) : resolve()));
      const body = fields.parse(req.body);
      const operationId = z.string().min(1).max(512).optional().parse(req.get('x-openchamber-operation-id')) ?? body.id ?? randomUUID();
      const operation = z.enum(['prompt', 'command', 'synthetic', 'model', 'agent']).parse(suffix.slice(1));
      const reply = await runtime.dispatchConversationNative({ sessionId, directory, operationId, operation, payload: body, text: body.text });
      if (reply.status === 204) return res.status(204).end();
      return res.json({ data: reply.data });
    } catch (error) {
      const parsed = failure.safeParse(error);
      if (!parsed.success && !(error instanceof z.ZodError) && !(error instanceof TypeError)) return next(error);
      const status = parsed.success ? parsed.data.status ?? parsed.data.statusCode ?? 409 : 400;
      return res.status(status).json({ code: parsed.success ? parsed.data.code : 'BOT_INVALID_REQUEST' });
    }
  };
  return createBotWorkGoalHttp({ owner: workGoals, readBinding: readWorkSession, readQueueSpace, getSpaceArchive, assertStarted, next: ordinary });
}
