import express from 'express';
import { z } from 'zod';
import { BotServiceError } from './services/contracts.js';
import { setSessionMetadata, parseConditionalMetadataTarget } from '../openchamber-sessions/session-metadata-route.js';
import { requestedDirectories, spaceRouteOf } from '../spaces/dispatcher.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import { withoutChildGoalProjection } from '../spaces/session-goal-projection.js';
import type { RequestHandler } from '../shared/http-contracts.js';
import type { createBotWorkGoalQueues } from './work-queue-goals.js';
import type { createBotWorkSessions } from './work-sessions.js';
import type { BotWorkQueueTarget } from './work-queue.js';

type Options = {
  readonly owner: ReturnType<typeof createBotWorkGoalQueues> | null | undefined;
  readonly readBinding: ReturnType<typeof createBotWorkSessions>['read'] | undefined;
  readonly readQueueSpace: ReturnType<typeof createBotWorkSessions>['readQueueSpace'] | undefined;
  readonly getSpaceArchive?: (() => { sessionDirectory(spaceId: string, sessionId: string): string | null } | null) | undefined;
  readonly assertStarted: () => void;
  readonly next: RequestHandler;
};
const metadataBody = z.object({ patch: z.unknown().optional(), directory: z.unknown().optional(), expected: z.unknown().optional() }).passthrough();
const goalStatus = z.object({
  status: z.enum(['active', 'paused']).optional(), statusReason: z.enum(['', 'resumed']).optional(),
  blockedStreak: z.literal(0).optional(), turnsUsed: z.literal(0).optional(), updatedAt: z.number().int().nonnegative().optional(),
}).strict();
const goalPatch = z.object({ openchamber: z.object({ goal: goalStatus }).strict() }).strict();
const childPatch = z.record(z.string(), z.json());
const failure = z.object({ code: z.string(), status: z.number().optional(), statusCode: z.number().optional() });
const listSchema = z.object({ data: z.array(z.object({
  id: z.string(), location: z.object({ directory: z.string() }), metadata: z.unknown().optional(),
}).passthrough()) }).passthrough();

function refuse(code = 'BOT_WORK_GOAL_CONTROL_UNAVAILABLE', status = 409): never {
  throw new BotServiceError(code, 'The captured work goal cannot perform this operation.', 'needs-you', status);
}

export function createBotWorkGoalHttp(options: Options): RequestHandler {
  const { owner } = options;
  if (!owner) return options.next;
  const json = express.json({ limit: '1mb' });
  return async (req, res, next) => {
    const url = new URL(req.originalUrl || req.url, 'http://localhost');
    const route = spaceRouteOf(req, url);
    const path = (route?.path ?? url.pathname).replace(/\/$/, '');
    const objective = /^\/api\/goals\/objective\/([^/]+)$/i.exec(path);
    const metadata = /^\/api\/openchamber\/sessions\/([^/]+)\/metadata(?:\/compare-and-set)?$/i.exec(path);
    const session = /^\/api\/session\/([^/]+)(\/interrupt)?$/i.exec(path);
    const list = req.method === 'GET' && path.toLowerCase() === '/api/session' && route;
    if (!objective && !metadata && !session && !list) return options.next(req, res, next);
    const checkTarget = async (target: BotWorkQueueTarget) => {
      const binding = await options.readBinding?.(target.sessionId);
      const capture = target.capture;
      if (!binding?.space || binding.agent || binding.botId !== capture.botId || binding.projectId !== capture.projectId
        || binding.directory !== capture.directory || binding.space.spaceId !== capture.spaceId
        || binding.space.rootSessionId !== capture.rootSessionId || binding.space.hostDirectory !== capture.hostDirectory) {
        refuse('BOT_WORK_SCOPE_MISMATCH');
      }
      if (route && route.spaceId !== capture.spaceId
        || requestedDirectories(req, url).some((directory) => directory !== capture.directory)) refuse('BOT_WORK_SCOPE_MISMATCH', 403);
      return binding;
    };
    try {
      if (list) {
        const queue = await owner.queues.forSpace(list.spaceId);
        if (!queue) return options.next(req, res, next);
        options.assertStarted();
        if (!options.readQueueSpace) refuse();
        if (requestedDirectories(req, url).some((directory) => directory !== queue.capture.directory)) refuse('BOT_WORK_SCOPE_MISMATCH', 403);
        const space = await options.readQueueSpace(queue.capture);
        const parsed = listSchema.safeParse(await (await space.fetchInCapturedSpace(`http://space.invalid/api/session${url.search}`, {
          headers: { 'x-opencode-directory': encodeURIComponent(queue.capture.directory) },
        })).json());
        if (!parsed.success) refuse('BOT_WORK_GOAL_SESSION_LIST_INVALID', 502);
        const body = parsed.data;
        const data = [];
        for (const row of body.data) {
          const target = await owner.goals.ownedTarget(row.id);
          if (!target) { data.push(withoutChildGoalProjection(row)); continue; }
          await checkTarget(target);
          if (row.location.directory !== target.capture.directory) refuse('BOT_WORK_SCOPE_MISMATCH');
          data.push({ ...row, metadata: await owner.goals.projectMetadata(target, row.metadata), openchamberGoalProjection: 'projected' });
        }
        return res.json({ ...withoutChildGoalProjection(body), data });
      }
      const encodedId = objective?.[1] ?? metadata?.[1] ?? session?.[1];
      if (!encodedId) return options.next(req, res, next);
      const id = decodeURIComponent(encodedId);
      const target = await owner.goals.ownedTarget(id);
      if (!target) return options.next(req, res, next);
      if (session && !session[2] && !route && (req.method === 'GET' || req.method === 'HEAD')) {
        const binding = await options.readBinding?.(id);
        const directory = binding?.space ? options.getSpaceArchive?.()?.sessionDirectory(binding.space.spaceId, id) : null;
        if (directory && requestedDirectories(req, url).every((candidate) => candidate === directory)) return options.next(req, res, next);
      }
      options.assertStarted();
      if (target.sessionId !== id) refuse('BOT_WORK_SCOPE_MISMATCH');
      const binding = await checkTarget(target);
      if (objective) {
        if (req.method !== 'GET') refuse();
        const content = await owner.goals.readObjective(id);
        return content === null ? res.status(404).json({ error: 'objective not found' }) : res.json({ content });
      }
      if (session && !session[2] && req.method === 'GET') return res.json({ data: await owner.goals.project(target) });
      if (metadata && req.method === 'GET') {
        const projected = await owner.goals.project(target);
        return res.json({ metadata: projected.metadata, openchamberGoalProjection: projected.openchamberGoalProjection });
      }
      if (req.method !== 'POST') refuse();
      if (session?.[2]) {
        const values = url.searchParams.getAll('resume');
        if (values.length > 1) refuse('BOT_INVALID_REQUEST', 400);
        const resume = z.enum(['true', 'false']).optional().parse(values[0]) === 'true';
        return res.json({ interrupted: (await owner.control(target, 'stop', resume)).interrupted });
      }
      await new Promise<void>((resolve, reject) => json(req, res, (error) => error ? reject(error) : resolve()));
      if (!metadata) refuse();
      if (path.toLowerCase().endsWith('/compare-and-set')) {
        const parsed = parseConditionalMetadataTarget(id, metadataBody.parse(req.body ?? {}));
        if (parsed.directory && parsed.directory !== target.capture.directory) refuse('BOT_WORK_SCOPE_MISMATCH', 403);
        const patch = childPatch.parse(parsed.patch);
        if (binding.role === 'auxiliary') refuse('BOT_WORKER_CONTROL_OWNED', 403);
        const namespace = patch.openchamber === undefined ? undefined : childPatch.parse(patch.openchamber);
        if (namespace && Object.hasOwn(namespace, 'goal')) refuse();
        return res.json({ ...await owner.goals.patchMetadata({ target, patch, expected: parsed.expected }), openchamberGoalProjection: 'projected' });
      }
      const result = await setSessionMetadata(id, metadataBody.parse(req.body ?? {}), async (_id, patch, directory) => {
        if (directory && directory !== target.capture.directory) refuse('BOT_WORK_SCOPE_MISMATCH', 403);
        const parsed = childPatch.parse(patch);
        const namespace = parsed.openchamber === undefined ? undefined : childPatch.parse(parsed.openchamber);
        if (namespace && Object.hasOwn(namespace, 'goal')) {
          const control = goalPatch.parse(parsed).openchamber.goal;
          let action: 'pause' | 'resume' | null;
          switch (control.status) {
            case 'paused': action = 'pause'; break;
            case 'active': action = 'resume'; break;
            case undefined: action = control.statusReason === 'resumed' ? 'resume' : null; break;
            default: return control.status satisfies never;
          }
          if (action) {
            const result = await owner.control(target, action);
            if (!result.session) refuse();
            return result.session.metadata;
          }
          return (await owner.goals.project(target)).metadata;
        }
        if (binding.role === 'auxiliary') refuse('BOT_WORKER_CONTROL_OWNED', 403);
        return (await owner.goals.patchMetadata({ target, patch: parsed })).metadata;
      });
      return res.json({ ...result, openchamberGoalProjection: 'projected' });
    } catch (cause) {
      const parsed = failure.safeParse(cause);
      if (parsed.success) return res.status(parsed.data.status ?? parsed.data.statusCode ?? 409).json({ code: parsed.data.code });
      if (cause instanceof OpenChamberControlError) return res.status(Number(cause.statusCode) || 500).json({ error: cause.message });
      if (cause instanceof z.ZodError || cause instanceof TypeError) return res.status(400).json({ code: 'BOT_INVALID_REQUEST' });
      return next(cause);
    }
  };
}
