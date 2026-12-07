import fs from 'node:fs/promises';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import express from 'express';
import { afterEach, vi } from 'vitest';
import { fixture } from './work-goal-lifecycle.test-support.js';
import { configureQueueGoalPeer } from './work-queue-goals.test-support.js';
import { createHostFixture } from './host.test-support.js';
import { createBotsConfig } from './config.js';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { createMessageQueueRuntime } from '../message-queue/runtime.js';
import { assistantRecord } from '../session-goal/runtime.fixture.js';
import { registerSessionGoalRoutes } from '../session-goal/routes.js';
import { createSessionMetadataStore } from '../openchamber-sessions/session-metadata-store.js';
import { setSessionMetadata, compareAndSetSessionMetadata } from '../openchamber-sessions/session-metadata-route.js';
import { spaceRouteOf } from '../spaces/dispatcher.js';

const requestFetch = globalThis.fetch;
const fixtures = [];
afterEach(async () => {
  try { for (const f of fixtures.splice(0)) await f.close(); }
  finally { vi.restoreAllMocks(); vi.useRealTimers(); }
});

/** The constructed host owns admission, HTTP queues and goals; only Space wire replies are controlled. */
export async function hostWorkQueueFixture({ withHub = true, start = true, eventHub } = {}) {
  const f = await fixture();
  const peer = configureQueueGoalPeer(f);
  f.state.beforePrompt = async () => {
    f.state.active[f.state.prompts.at(-1).sessionID] = { type: 'busy' };
  };
  const signals = new EventEmitter();
  const warnings = [];
  const interrupts = [];
  const archived = new Map();
  const controls = {
    beforeInterrupt: async () => {}, beforeChildMetadata: async () => {},
    beforeGoalWrite: async () => {}, beforeControlDispatch: async () => {}, interruptStatus: 200,
  };
  const dispatchInside = f.spacesHost.dispatcher.requestInside;
  f.spacesHost.dispatcher.requestInside = async (id, input) => {
    if (input.path.includes('/interrupt')) await controls.beforeControlDispatch(input);
    return dispatchInside(id, input);
  };
  const childMetadata = createSessionMetadataStore({
    dataDir: `${f.dataDir}/ordinary-space`,
    openCode: {
      read: async (id) => f.state.sessions.get(id)?.metadata ?? null,
      write: async (id, metadata) => { f.state.sessions.get(id).metadata = metadata; },
    },
  });
  const events = eventHub ?? createGlobalMessageStreamHub({
    buildOpenCodeUrl: () => { throw new Error('No upstream event connection'); },
    getOpenCodeAuthHeaders: () => ({}), deltaCoalesceWindowMs: 0,
  });
  const child = createMessageQueueRuntime({
    dataDir: `${f.dataDir}/ordinary-space`, globalEventHub: events, isDeliveryHeld: () => true,
    buildOpenCodeUrl: () => { throw new Error('The held ordinary queue cannot dispatch'); },
    getOpenCodeAuthHeaders: () => ({}),
  });
  await child.load();
  const capturedReply = f.state.respond;
  f.state.respond = async (input) => {
    if (input.route === '/api/message-queue') return { status: 200, body: child.snapshot() };
    if (input.route === '/api/session' && input.method === 'GET') return {
      status: 200, body: { data: [...f.state.sessions.values()], cursor: {} },
    };
    const metadata = /^\/api\/openchamber\/sessions\/([^/]+)\/metadata(\/compare-and-set)?$/.exec(input.route);
    if (metadata) {
      await controls.beforeChildMetadata(input);
      const body = input.method === 'GET'
        ? { metadata: await childMetadata.get(metadata[1], { directory: f.directory }) }
        : metadata[2]
          ? await compareAndSetSessionMetadata(metadata[1], input.body, (id, decide, directory) => childMetadata.updateSessionMetadata(id, decide, { directory }))
          : await setSessionMetadata(metadata[1], input.body, (id, patch, directory) => childMetadata.setSessionMetadata(id, patch, { directory }));
      return { status: 200, body };
    }
    const interrupted = /^\/api\/session\/([^/]+)\/interrupt$/.exec(input.route);
    if (interrupted) {
      interrupts.push({ sessionId: interrupted[1], body: input.body, headers: input.headers, query: Object.fromEntries(input.query) });
      await controls.beforeInterrupt(input);
      if (input.query.get('resume') === 'true') f.state.active[interrupted[1]] = { type: 'busy' };
      else delete f.state.active[interrupted[1]];
      return { status: controls.interruptStatus, body: { interrupted: true } };
    }
    return capturedReply(input);
  };
  f.state.active[f.sessionId] = { type: 'busy' };
  const h = await createHostFixture({
    repositoryFixture: { root: f.dataDir, dataDir: f.dataDir, project: f.project },
    getSpacesHost: () => f.spacesHost, workQueueHub: withHub ? events : undefined,
    getSpaceArchive: () => ({ sessionDirectory: (spaceId, sessionId) =>
      spaceId === f.state.spaces[0]?.id ? archived.get(sessionId)?.location.directory ?? null : null }),
    onBroadcast: (event) => signals.emit('broadcast', event),
    logger: { warn: (...args) => { warnings.push(args); signals.emit('warning', args); } },
    fetchImpl: async () => { throw new Error('No external service is configured'); },
  });
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: h.projectConfigRuntime });
  await config.createDefinition(f.state.bot, 0);
  let host = h.host;
  let server;
  let origin;
  const serve = async () => {
    const app = express();
    app.use((req, res, next) => req.get('authorization') === 'Bearer controlled-client' ? next() : res.sendStatus(401));
    host.registerRoutes(app);
    const ordinary = express.Router();
    ordinary.use(express.json({ limit: '1mb' }));
    registerSessionGoalRoutes(ordinary);
    ordinary.get('/api/session', (_req, res) => res.json({ data: [...f.state.sessions.values()], cursor: {} }));
    ordinary.get('/api/session/:id', (req, res) => res.json({ data: archived.get(req.params.id) ?? f.state.sessions.get(req.params.id) }));
    ordinary.get('/api/openchamber/sessions/:id/metadata', async (req, res) => res.json({
      metadata: await childMetadata.get(req.params.id, { directory: f.directory }),
    }));
    for (const suffix of ['', '/compare-and-set']) ordinary.post(`/api/openchamber/sessions/:id/metadata${suffix}`, async (req, res) => res.json(suffix
      ? await compareAndSetSessionMetadata(req.params.id, req.body, (id, decide, directory) => childMetadata.updateSessionMetadata(id, decide, { directory }))
      : await setSessionMetadata(req.params.id, req.body, (id, patch, directory) => childMetadata.setSessionMetadata(id, patch, { directory }))));
    app.use((req, res, next) => {
      const url = new URL(req.originalUrl, 'http://localhost');
      const route = spaceRouteOf(req, url);
      const previous = req.url;
      if (route) req.url = route.path + url.search;
      return ordinary(req, res, (error) => { req.url = previous; next(error); });
    });
    app.use((_req, res) => res.status(418).json({ ordinary: true }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, 'localhost', resolve));
    origin = `http://localhost:${server.address().port}`;
  };
  await serve();
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const record = to.includes('/bots/work-goal-lifecycle/') ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
    if (record) await controls.beforeGoalWrite(record);
    await rename(from, to);
    if (record) signals.emit('goal', record);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const schedule = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    const timer = schedule(callback, delay, ...args);
    if (delay === 3_000) signals.emit('goal-kickoff');
    return timer;
  });
  let sequence = 0;
  const emit = (sessionId = f.sessionId, context = {}) => events.injectEvent({
    payload: { id: `host-goal-${++sequence}`, type: 'session.execution.succeeded', created: Date.now(),
      data: { sessionID: sessionId }, durable: { aggregateID: sessionId, seq: sequence } },
    directory: f.directory, spaceId: f.state.spaces[0].id, ...context,
  });
  const request = async (suffix = '', method = 'GET', body, {
    sessionId = f.sessionId, spaceId = f.state.spaces[0].id, token = true,
  } = {}) => {
    const route = suffix === 'snapshot' ? `/api/spaces/${spaceId}/message-queue`
      : `/api/spaces/${spaceId}/message-queue/sessions/${sessionId}${suffix}`;
    const input = { method, headers: {} };
    if (token) input.headers.authorization = 'Bearer controlled-client';
    input.headers['content-type'] = 'application/json';
    input.headers['x-opencode-directory'] = encodeURIComponent(f.directory);
    if (body !== undefined) input.body = JSON.stringify(body);
    const response = await requestFetch(origin + route, input);
    return { status: response.status, body: response.status === 401 ? null : await response.json() };
  };
  const next = (name, accepts) => {
    const deferred = Promise.withResolvers();
    const listener = (value) => {
      if (!accepts(value)) return;
      signals.off(name, listener); deferred.resolve(value);
    };
    signals.on(name, listener);
    return deferred.promise;
  };
  const result = {
    ...f, ...peer, events, warnings, child, config, request, next, controls, interrupts, archived, broadcasts: h.calls.events,
    get host() { return host; },
    input: (text, goal = { tokenBudget: null }) => {
      const input = { directory: f.directory, item: { content: text, text, context: [], attachments: [],
        sendConfig: { providerID: 'granted', modelID: 'flash' } } };
      if (goal) input.item.goal = goal;
      return input;
    },
    async start() { return host.start(); },
    async api(route, method = 'GET', body, { directory = f.directory, token = true } = {}) {
      const input = { method, headers: {} };
      if (token) input.headers.authorization = 'Bearer controlled-client';
      if (directory) input.headers['x-opencode-directory'] = encodeURIComponent(directory);
      input.headers['content-type'] = 'application/json';
      if (body !== undefined) input.body = JSON.stringify(body);
      const response = await requestFetch(origin + route, input);
      return { status: response.status, body: response.status === 401 ? null
        : response.headers.get('content-type')?.includes('application/json') ? await response.json() : { error: await response.text() } };
    },
    async saveBot(bot) {
      f.state.bot = bot;
      const current = await config.readDefinitions(['project']);
      await config.saveDefinitions([bot], current.revision);
    },
    emit,
    async auxiliary() {
      const admission = await f.work.admit({
        action: 'session.create', callerSessionId: f.sessionId, contextSessionId: f.sessionId,
        input: { prompt: 'Verify calculator addition.', ownWork: true },
      });
      const placed = await admission.creation.place({
        directory: f.project.path, selection: { model: { providerID: 'granted', modelID: 'flash' } },
      });
      const id = admission.creation.allocation.sessionId;
      await admission.creation.allocation.beforeCreate(placed.directory);
      f.state.sessions.set(id, { id, location: { directory: f.directory }, model: { id: 'flash', providerID: 'granted' },
        metadata: { openchamber: { kind: 'operator-child', parentID: f.sessionId } }, time: { created: 1 } });
      f.state.active[id] = { type: 'busy' };
      return id;
    },
    async idle(sessionId = f.sessionId) {
      delete f.state.active[sessionId]; emit(sessionId);
      await vi.advanceTimersByTimeAsync(500);
    },
    completed(sessionId = f.sessionId) {
      f.state.messages.set(sessionId, [assistantRecord({
        sessionID: sessionId, model: { providerID: 'granted', id: 'flash' },
        content: [{ type: 'text', text: 'The calculator is finished and verified.' }],
        time: { created: Date.now() + 1, completed: Date.now() + 2 },
      })]);
      delete f.state.active[sessionId];
    },
    async reopen() {
      await host.stop(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
      host = h.buildHost(); await serve(); return host.start();
    },
    async close() {
      try { await host.stop(); }
      finally {
        child.stop(); await child.drain(); events.stop();
        server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
        await h.close();
      }
    },
  };
  fixtures.push(result);
  if (start) await host.start();
  return result;
}

export async function hostWorkGoalFixture() {
  const f = await hostWorkQueueFixture();
  const admitted = await f.request('/items', 'POST', f.input('Verify calculator addition with zero.'));
  if (admitted.status !== 200) throw new Error('Controlled goal admission failed');
  const sent = f.next('broadcast', (event) => event.type === 'openchamber:message-queue.updated'
    && event.properties.session.sendingId === null && !event.properties.session.items.length);
  await f.idle();
  await sent;
  return f;
}
