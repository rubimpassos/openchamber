import path from 'node:path';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { BotServiceError } from './services/contracts.js';
import { createMessageQueueRuntime, parseQueuedItemInput } from '../message-queue/runtime.js';
import type { TranslatedEvent } from '../event-stream/translate-v2.js';
import type { createBotWorkSessions } from './work-sessions.js';
import { workQueueCaptureSchema as captureSchema, storedWorkQueueCaptureSchema as storedCaptureSchema } from './work-queue-contract.js';
import type { BotWorkQueueCapture, BotWorkQueueTarget, BotWorkQueueOptions } from './work-queue-contract.js';
export type { BotWorkQueueCapture, BotWorkQueueTarget, BotWorkQueueSpace, BotWorkQueueOptions, BotWorkQueuedGoalPreparation } from './work-queue-contract.js';

const text = z.string().min(1);
const selectionSchema = z.object({ providerID: text, modelID: text, agent: text.optional(), variant: text.optional() });
const eventSessionSchema = z.object({
  sessionID: text.optional(),
  info: z.object({ id: text.optional(), sessionID: text.optional(), directory: text.optional() }).optional(),
});

function refuse(code: string, status = 409): never {
  throw new BotServiceError(code, 'The recorded Bot work queue cannot perform this operation.', 'needs-you', status);
}

export async function createBotWorkQueue(options: BotWorkQueueOptions) {
  const capture = captureSchema.parse(options.capture);
  const captures = createBotAdapterState({ dataDir: options.dataDir, name: 'work-queue-captures', schema: storedCaptureSchema });
  await captures.own({ spaceId: capture.spaceId }, async () => {
    const saved = await captures.read({ spaceId: capture.spaceId });
    if (saved && JSON.stringify(saved.capture) !== JSON.stringify(capture)) refuse('BOT_WORK_QUEUE_CAPTURE_CHANGED');
    if (!saved) await captures.write({ spaceId: capture.spaceId }, { version: 1, capture });
  });
  let lifecycle: { state: 'ready' } | { state: 'running'; unsubscribe: () => void } | { state: 'stopped' } = { state: 'ready' };
  const operations = new Set<Promise<unknown>>();
  const assertOpen = () => {
    if (lifecycle.state === 'stopped') refuse('BOT_WORK_QUEUE_STOPPED', 503);
  };
  const owns = (binding: Awaited<ReturnType<BotWorkQueueOptions['readWorkSession']>>) =>
    binding !== null && binding.botId === capture.botId && binding.projectId === capture.projectId
    && binding.directory === capture.directory && binding.space?.spaceId === capture.spaceId
    && binding.space.rootSessionId === capture.rootSessionId && binding.space.hostDirectory === capture.hostDirectory;
  const targetFor = async (sessionId: string, directory = capture.directory): Promise<BotWorkQueueTarget> => {
    assertOpen();
    const binding = await options.readWorkSession(sessionId);
    assertOpen();
    if (directory !== capture.directory || binding?.sessionId !== sessionId || !owns(binding)) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
    return { capture, sessionId };
  };
  const assertSelection = ({ providerID, modelID }: z.output<typeof selectionSchema>) => {
    if (providerID !== capture.providerID || providerID === 'openchamber' && modelID === 'auto') {
      refuse('BOT_WORK_QUEUE_SELECTION_REFUSED', 400);
    }
  };
  const queueOptions: Parameters<typeof createMessageQueueRuntime>[0] = {
      queueOwner: 'bot-work',
      dataDir: path.join(options.dataDir, 'bots', 'work-queues', capture.spaceId),
      globalEventHub: {
        subscribeEvent: (listener) => options.globalEventHub.subscribeEvent((event) => {
        if (event.spaceId !== capture.spaceId
          || event.directory !== capture.directory && event.directory !== 'global') return;
        const accepted: TranslatedEvent[] = [];
        for (const payload of event.translated()) {
          const identity = eventSessionSchema.safeParse(payload.properties);
          if (!identity.success) continue;
          const { info, sessionID } = identity.data;
          const sessionId = sessionID ?? info?.sessionID ?? info?.id;
          if (!sessionId || info?.directory !== undefined && info.directory !== capture.directory) continue;
          if (queue.sessionSnapshot(sessionId).directory === capture.directory) accepted.push(payload);
        }
        if (accepted.length) return listener({ ...event, translated: () => accepted });
      }, { spaces: true }),
      subscribeStatus: (listener) => options.globalEventHub.subscribeStatus(listener),
    },
    buildOpenCodeUrl: (route) => `http://space.invalid${route}`,
    getOpenCodeAuthHeaders: () => ({}),
    fetchImpl: async (input, init) => {
      assertOpen();
      const { body, ...requestOptions } = init ?? {};
      const request = new Request(input, body === undefined ? requestOptions : { ...requestOptions, body });
      const url = new URL(request.url);
      const session = /^\/api\/session\/([^/]+)/.exec(url.pathname);
      const target = session?.[1] && url.pathname !== '/api/session/active'
        ? await targetFor(decodeURIComponent(session[1])) : null;
      const directory = url.searchParams.get('directory');
      if (directory !== null && directory !== capture.directory) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
      url.searchParams.delete('directory');
      url.searchParams.set('location[directory]', capture.directory);
      request.headers.set('x-opencode-directory', encodeURIComponent(capture.directory));
      request.headers.set('x-opencode-directory-encoding', 'uri');
      const space = await options.readReadyCapturedSpace(capture);
      if (request.method !== 'GET' && request.method !== 'HEAD' && space.dispatchAdmission === 'queue') {
        if (!target) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
        await options.assertCurrentWorkDispatch(target);
      }
      assertOpen();
      return space.fetchInCapturedSpace(new Request(url, request));
    },
    assertDispatchAdmission: async (input) => {
      if (input.directory !== capture.directory) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
      assertSelection(selectionSchema.parse(input.selection));
    },
    sessionKnowledgeRuntime: { sync: async (sessionId, directory) => {
      const target = await targetFor(sessionId, directory);
      const space = await options.readReadyCapturedSpace(capture);
      if (space.dispatchAdmission === 'queue') await options.assertCurrentWorkDispatch(target);
      assertOpen();
      await space.syncKnowledgeInCapturedSpace(target);
      return true;
    } },
    prepareSessionGoal: async (input) => {
      const itemId = queue.sessionSnapshot(input.sessionID).sendingId;
      if (!itemId) refuse('BOT_WORK_QUEUE_GOAL_IDENTITY_REQUIRED');
      const target = await targetFor(input.sessionID, input.directory);
      assertSelection(selectionSchema.parse({ providerID: input.providerID, modelID: input.modelID }));
      const space = await options.readReadyCapturedSpace(capture);
      if (space.dispatchAdmission === 'queue') await options.assertCurrentWorkDispatch(target);
      assertOpen();
      await space.prepareGoalInCapturedSpace({ ...input, operationId: `queue:${itemId}` });
    },
    isDeliveryHeld: () => lifecycle.state !== 'running',
    broadcastGlobalUiEvent: (event) => options.publishCapturedQueueUpdate({ capture, event }),
  };
  const queue = createMessageQueueRuntime(options.onPromptSent === undefined
    ? queueOptions : { onPromptSent: options.onPromptSent, ...queueOptions });
  if (options.dispatchNative) {
    const dispatchNative = options.dispatchNative;
    queue.setNativeDispatch(async (input) => {
      const target = await targetFor(input.sessionId, input.directory);
      await options.assertCurrentWorkDispatch(target);
      assertOpen();
      const item = queue.sessionSnapshot(input.sessionId).items.find((entry) => `queue:${entry.id}` === input.admissionId);
      if (!item) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
      return dispatchNative({ ...input, target, goal: item.goal ?? null, isCurrent: () => lifecycle.state === 'running'
        && input.admissionId === `queue:${queue.sessionSnapshot(input.sessionId).sendingId}` });
    });
  }
  await queue.load();
  const manage = <Result>(sessionId: string, operation: () => Promise<Result>) => {
    const pending = targetFor(sessionId).then(operation);
    operations.add(pending);
    void pending.then(() => operations.delete(pending), () => operations.delete(pending));
    return pending;
  };
  return {
    capture,
    snapshot: queue.snapshot,
    readSession: (sessionId: string) => manage(sessionId, async () => ({ revision: queue.snapshot().revision, session: { ...queue.sessionSnapshot(sessionId), directory: capture.directory } })),
    sessionSnapshot: (sessionId: string) => manage(sessionId, async () => ({
      ...queue.sessionSnapshot(sessionId), directory: capture.directory,
    })),
    enqueue: async (...[sessionId, directory, input]: Parameters<typeof queue.enqueue>) => {
      if (!sessionId) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
      if (directory !== capture.directory) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
      return manage(sessionId, () => {
        const item = parseQueuedItemInput(input);
        if (item.origin || item.scheduledTask) refuse('BOT_WORK_QUEUE_COMPOSER_REQUIRED', 400);
        assertSelection(selectionSchema.parse(item.sendConfig));
        return queue.enqueue(sessionId, capture.directory, item);
      });
    },
    remove: (sessionId: string, itemId: string) => manage(sessionId, () => queue.remove(sessionId, itemId)),
    take: (sessionId: string, itemId: string) => manage(sessionId, () => queue.take(sessionId, itemId)),
    takeAll: (sessionId: string) => manage(sessionId, () => queue.takeAll(sessionId)),
    reorder: (sessionId: string, itemIds: readonly string[]) => manage(sessionId, () => queue.reorder(sessionId, [...itemIds])),
    clear: (sessionId: string) => manage(sessionId, () => queue.clear(sessionId)),
    start() {
      switch (lifecycle.state) {
        case 'ready': lifecycle = { state: 'running', unsubscribe: queue.start() }; return;
        case 'running': return;
        case 'stopped': return refuse('BOT_WORK_QUEUE_STOPPED', 503);
        default: lifecycle satisfies never; throw new TypeError('Unknown queue lifecycle');
      }
    },
    async stop() {
      switch (lifecycle.state) {
        case 'running': lifecycle.unsubscribe(); break;
        case 'ready':
        case 'stopped': break;
        default: lifecycle satisfies never; throw new TypeError('Unknown queue lifecycle');
      }
      lifecycle = { state: 'stopped' };
      queue.stop();
      await Promise.allSettled([...operations]);
      await queue.drain();
    },
    drain: queue.drain,
  };
}

type WorkQueue = Awaited<ReturnType<typeof createBotWorkQueue>>;
type WorkQueueOwnerOptions = Omit<BotWorkQueueOptions, 'capture'> & {
  readonly captureForSession: (sessionId: string) => Promise<BotWorkQueueCapture>;
  readonly listWorkSessions: ReturnType<typeof createBotWorkSessions>['list'];
};

export function createBotWorkQueues(options: WorkQueueOwnerOptions) {
  const captures = createBotAdapterState({ dataDir: options.dataDir, name: 'work-queue-captures', schema: storedCaptureSchema });
  const queues = new Map<string, Promise<WorkQueue>>();
  let lifecycle: 'ready' | 'running' | 'stopped' = 'ready';
  const assertOpen = () => { if (lifecycle === 'stopped') refuse('BOT_WORK_QUEUE_STOPPED', 503); };
  const retain = (capture: BotWorkQueueCapture) => {
    assertOpen();
    const existing = queues.get(capture.spaceId);
    if (existing) return existing;
    const pending = createBotWorkQueue({ ...options, capture }).then(async (queue) => {
      if (lifecycle === 'stopped') { await queue.stop(); refuse('BOT_WORK_QUEUE_STOPPED', 503); }
      if (lifecycle === 'running') queue.start();
      return queue;
    });
    queues.set(capture.spaceId, pending);
    void pending.catch(() => { if (queues.get(capture.spaceId) === pending) queues.delete(capture.spaceId); });
    return pending;
  };
  const forSession = async (sessionId: string) => {
    const binding = await options.readWorkSession(sessionId);
    if (!binding?.space) refuse('BOT_WORK_QUEUE_SCOPE_MISMATCH');
    const saved = await captures.read({ spaceId: binding.space.spaceId });
    return retain(saved?.capture ?? await options.captureForSession(sessionId));
  };
  return {
    forSession,
    async forSpace(spaceId: string) {
      const saved = await captures.read({ spaceId });
      if (saved) return retain(saved.capture);
      const binding = (await options.listWorkSessions()).find((entry) => entry.space?.spaceId === spaceId);
      return binding ? forSession(binding.sessionId) : null;
    },
    async start() {
      assertOpen();
      for (const { capture } of await captures.list()) await retain(capture);
      assertOpen();
      lifecycle = 'running';
      for (const queue of queues.values()) (await queue).start();
    },
    async stop() {
      lifecycle = 'stopped';
      const results = await Promise.allSettled([...queues.values()].map(async (queue) => (await queue).stop()));
      const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Bot work queues could not drain');
    },
  };
}
