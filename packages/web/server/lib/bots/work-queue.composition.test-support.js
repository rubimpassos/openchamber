import express from 'express';
import { EventEmitter } from 'node:events';
import { createWorkFixture } from './work-sessions.test-support.js';
import { createBotWorkQueues } from './work-queue.js';
import { createBotConversationHttpGuard } from './conversation-http.js';
import { createMessageQueueRuntime, registerMessageQueueRoutes } from '../message-queue/runtime.js';
import { registerSessionKnowledgeRoutes } from '../session-knowledge/routes.js';

/** Native session/placement and queue owners are real; OpenCode and the Space place are controlled peers. */
export async function createWorkQueueCompositionFixture() {
  const f = await createWorkFixture({ isolated: true, withSpace: true });
  const main = (await f.chats.ensureMain('bot')).session;
  const work = await f.call(main.sessionId, 'session.create', { projectId: 'alpha', prompt: 'Read the project.' });
  const changes = new EventEmitter();
  const events = new Set();
  const statuses = new Set();
  const updates = [];
  const state = { snapshot: 'ready', knowledge: true, syncs: [], running: true,
    knowledgeGate: Promise.resolve(), onKnowledge: () => {} };
  const hub = {
    subscribeEvent: (listener) => { events.add(listener); return () => events.delete(listener); },
    subscribeStatus: (listener) => { statuses.add(listener); return () => statuses.delete(listener); },
  };
  const makeOwner = () => createBotWorkQueues({
    dataDir: f.root, globalEventHub: hub,
    readWorkSession: (id) => f.chats.work.read(id), listWorkSessions: () => f.chats.work.list(),
    captureForSession: (id) => f.chats.work.captureQueue(id),
    readReadyCapturedSpace: (capture) => f.chats.work.readQueueSpace(capture),
    assertCurrentWorkDispatch: (target) => f.chats.work.assertQueueDispatch(target),
    publishCapturedQueueUpdate: ({ capture, event }) => {
      const update = { ...event, properties: { ...event.properties, queueOwner: 'bot-work', spaceId: capture.spaceId } };
      updates.push(update);
      changes.emit('update', update);
    },
  });
  let owner = makeOwner();
  await owner.start();
  const child = createMessageQueueRuntime({
    dataDir: `${f.root}/space-ordinary-queue`, globalEventHub: hub,
    buildOpenCodeUrl: (route) => `http://space.invalid${route}`, getOpenCodeAuthHeaders: () => ({}),
    isDeliveryHeld: () => true,
  });
  await child.load();
  f.childRoutes.use('/api/message-queue', (_req, res, next) => {
    if (state.snapshot === 'offline') return res.status(503).json({ error: 'Child unavailable' });
    if (state.snapshot === 'malformed') return res.json({ revision: 200, sessions: null });
    return next();
  });
  registerMessageQueueRoutes(f.childRoutes, child);
  registerSessionKnowledgeRoutes(f.childRoutes, { sessionKnowledgeRuntime: {
    sync: async (sessionId, directory) => {
      state.syncs.push({ sessionId, directory }); state.onKnowledge();
      await state.knowledgeGate;
      return state.knowledge;
    },
  } });
  const app = express();
  app.use((req, res, next) => req.get('authorization') === 'Bearer controlled-client' ? next() : res.sendStatus(401));
  app.use((req, res, next) => createBotConversationHttpGuard({
    runtime: { isConversationSession: async () => false },
    assertStarted: () => { if (!state.running) throw new Error('The controlled host is stopped'); },
    readWorkSession: (id) => f.chats.work.read(id), workQueues: owner,
    readQueueSpace: (capture) => f.chats.work.readQueueSpace(capture),
  })(req, res, next));
  app.use((_req, res) => res.status(418).json({ ordinary: true }));
  const server = await new Promise((resolve) => { const listening = app.listen(0, 'localhost', () => resolve(listening)); });
  const origin = `http://localhost:${server.address().port}`;
  const request = async (suffix = '', method = 'GET', body, { sessionId = work.sessionId, spaceId = f.spaceId, directory = f.spaceDirectory, token = true } = {}) => {
    const route = suffix === 'snapshot' ? `/api/spaces/${spaceId}/message-queue`
      : `/api/spaces/${spaceId}/message-queue/sessions/${sessionId}${suffix}`;
    const headers = {};
    if (token) headers.authorization = 'Bearer controlled-client';
    headers['content-type'] = 'application/json';
    headers['x-opencode-directory'] = encodeURIComponent(directory);
    const input = { method, headers };
    if (body !== undefined) input.body = JSON.stringify(body);
    const response = await fetch(`${origin}${route}`, input);
    return { status: response.status, body: response.status === 401 ? null : await response.json() };
  };
  const nextUpdate = (accepts) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const listener = (value) => { if (accepts(value)) { changes.off('update', listener); resolve(value); } };
    const timer = setTimeout(() => { changes.off('update', listener); reject(new Error('No queue update')); }, 10_000).unref();
    changes.on('update', listener);
    return promise.finally(() => clearTimeout(timer));
  };
  return {
    ...f, state, work, child, updates, request, nextUpdate,
    get owner() { return owner; },
    async reopen() { await owner.stop(); f.reopen(); owner = makeOwner(); await owner.start(); },
    async idle() {
      delete f.active[work.sessionId];
      f.messages.set(work.sessionId, []);
      const payload = { type: 'session.status', properties: { sessionID: work.sessionId, status: { type: 'idle' } } };
      for (const listener of events) listener({ directory: f.spaceDirectory, spaceId: f.spaceId, payload, translated: () => [payload] });
    },
    async close() {
      state.running = false;
      await owner.stop(); child.stop(); await child.drain();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await f.close();
    },
  };
}
