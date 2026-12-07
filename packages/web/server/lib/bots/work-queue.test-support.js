import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import express from 'express';
import { createBotWorkQueue } from './work-queue.js';
import { BotServiceError } from './services/contracts.js';

export const ROOT = 'ses_native_work_root';
export const AUXILIARY = 'ses_native_work_auxiliary';
export const CAPTURE = Object.freeze({
  spaceId: 'a1b2c3d4e5f6', rootSessionId: ROOT, botId: 'bot', projectId: 'project',
  hostDirectory: '/registered/project', directory: '/spaces/a1b2c3d4e5f6/project', providerID: 'fixture',
});
export const queued = (overrides = {}) => ({
  content: 'Continue the task', text: 'Continue the task', attachments: [], context: [],
  sendConfig: { providerID: 'fixture', modelID: 'captured', agent: 'build', variant: 'high' },
  ...overrides,
});

export async function createWorkQueueFixture() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-work-queue-');
  const events = new EventEmitter();
  const eventListeners = new Set();
  const statusListeners = new Set();
  const owners = [];
  const bindings = new Map([ROOT, AUXILIARY].map((sessionId) => [sessionId, {
    sessionId, directory: CAPTURE.directory, botId: CAPTURE.botId, projectId: CAPTURE.projectId,
    mainSessionId: 'ses_main', parentSessionId: sessionId === ROOT ? 'ses_main' : ROOT,
    role: sessionId === ROOT ? 'work' : 'auxiliary',
    space: { rootSessionId: ROOT, hostDirectory: CAPTURE.hostDirectory, spaceId: CAPTURE.spaceId },
  }]));
  const state = {
    ready: true, granted: true, writes: [], admissions: 0, transportAdmissions: 0,
    dispatchAdmission: 'queue', revokeAfterModel: false,
    bindingReadGate: Promise.resolve(), goalAvailable: true,
    sessions: new Map([ROOT, AUXILIARY].map((id) => [id, {
      busy: true, model: { providerID: 'fixture', id: 'current' }, agent: 'plan',
      messages: [], synthetics: new Map(), knowledge: false, goal: null,
    }])),
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.query['location[directory]'] !== CAPTURE.directory
      || decodeURIComponent(req.get('x-opencode-directory') ?? '') !== CAPTURE.directory) {
      return res.status(400).json({ error: 'Missing captured directory' });
    }
    next();
  });
  app.get('/api/session/active', (_req, res) => {
    res.json({ data: Object.fromEntries([...state.sessions].filter(([, session]) => session.busy).map(([id]) => [id, { type: 'busy' }])) });
    events.emit('activity-read');
  });
  app.get('/api/command', (_req, res) => res.json({ data: [{ name: 'review' }] }));
  app.get('/api/session/:id/message', (req, res) => res.json({ data: state.sessions.get(req.params.id).messages.toReversed(), cursor: {} }));
  app.get('/api/session/:id', (req, res) => res.json({ data: { id: req.params.id, location: { directory: CAPTURE.directory } } }));
  app.post('/api/session/:id/:operation', (req, res) => {
    const session = state.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Unknown session' });
    state.writes.push(req.params.operation);
    switch (req.params.operation) {
      case 'model':
        session.model = req.body.model;
        if (state.revokeAfterModel) state.granted = false;
        return res.status(204).end();
      case 'agent':
        session.agent = req.body.agent;
        return res.status(204).end();
      case 'synthetic':
        if (!session.synthetics.has(req.body.id)) session.synthetics.set(req.body.id, req.body);
        return res.json({ data: { id: req.body.id } });
      case 'prompt':
      case 'command': {
        if (req.params.operation === 'command' && req.body.name !== 'review') return res.status(404).json({ error: 'Unknown command' });
        const message = {
          type: 'user', text: req.params.operation === 'command' ? `Reviewed: ${req.body.text}` : req.body.text,
          files: req.body.files ?? [], agents: req.body.agents ?? [], model: session.model, agent: session.agent,
        };
        session.messages.push(message);
        session.busy = true;
        return res.json({ data: { id: `msg_${session.messages.length}` } });
      }
      default: return res.status(404).json({ error: 'Unexpected queue operation' });
    }
  });
  app.post('/fixture/knowledge', (req, res) => {
    state.sessions.get(req.body.sessionId).knowledge = true;
    res.json({ synced: true });
  });
  app.post('/fixture/goal', (req, res) => {
    if (!state.goalAvailable) {
      events.emit('goal-unavailable');
      return res.status(503).json({ error: 'Goal preparation is unavailable' });
    }
    state.sessions.get(req.body.sessionID).goal = req.body;
    res.json({ prepared: true });
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The fixture did not bind a TCP port');
  const origin = `http://127.0.0.1:${address.port}`;
  const fetchInCapturedSpace = (input, init) => {
    const request = new Request(input, init);
    if (state.dispatchAdmission === 'captured' && request.method !== 'GET' && request.method !== 'HEAD') {
      state.transportAdmissions += 1;
      if (!state.granted) {
        events.emit('admission-refused');
        throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Project access was revoked');
      }
    }
    const url = new URL(request.url);
    return fetch(new Request(`${origin}${url.pathname}${url.search}`, request));
  };
  const prepare = async (route, body) => {
    const response = await fetch(`${origin}${route}?location%5Bdirectory%5D=${encodeURIComponent(CAPTURE.directory)}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-opencode-directory': encodeURIComponent(CAPTURE.directory) },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Preparation failed: ${response.status}`);
    await response.json();
  };
  const options = {
    dataDir, capture: CAPTURE,
    readWorkSession: async (sessionId) => {
      await state.bindingReadGate;
      return bindings.get(sessionId) ?? null;
    },
    assertCurrentWorkDispatch: async () => {
      state.admissions += 1;
      if (!state.granted) {
        events.emit('admission-refused');
        throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Project access was revoked');
      }
    },
    readReadyCapturedSpace: async () => {
      if (!state.ready) {
        events.emit('space-unavailable');
        throw new BotServiceError('BOT_WORK_SPACE_UNAVAILABLE', 'Space is unavailable', 'needs-you', 503);
      }
      return {
        dispatchAdmission: state.dispatchAdmission,
        fetchInCapturedSpace,
        syncKnowledgeInCapturedSpace: ({ sessionId }) => prepare('/fixture/knowledge', { sessionId }),
        prepareGoalInCapturedSpace: (input) => prepare('/fixture/goal', input),
      };
    },
    globalEventHub: {
      subscribeEvent(listener) { eventListeners.add(listener); return () => eventListeners.delete(listener); },
      subscribeStatus(listener) { statusListeners.add(listener); return () => statusListeners.delete(listener); },
    },
    publishCapturedQueueUpdate: (update) => events.emit('queue-updated', update),
  };
  const next = (name, accepts = () => true) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const listener = (value) => { if (accepts(value)) { events.off(name, listener); resolve(value); } };
    const timer = setTimeout(() => { events.off(name, listener); reject(new Error(`No ${name} receipt`)); }, 8_000).unref();
    events.on(name, listener);
    return promise.finally(() => clearTimeout(timer));
  };
  const status = async (sessionId, type, spaceId = CAPTURE.spaceId, directory = CAPTURE.directory) => {
    state.sessions.get(sessionId).busy = type !== 'idle';
    const payload = { type: 'session.status', properties: { sessionID: sessionId, status: { type } } };
    await Promise.all([...eventListeners].map((listener) => listener({
      payload, directory, eventId: '', spaceId, origin: 'space',
      serialize: () => JSON.stringify(payload), translated: () => [payload],
    })));
  };
  return {
    dataDir, options, state, bindings, next, status,
    queueFile: path.join(dataDir, 'bots', 'work-queues', CAPTURE.spaceId, 'message-queue.json'),
    async open({ start = true, capture = CAPTURE } = {}) {
      const owner = await createBotWorkQueue({ ...options, capture });
      owners.push(owner);
      if (start) owner.start();
      return owner;
    },
    delivered: (sessionId = ROOT) => next('queue-updated', ({ event }) =>
      event.properties.session.sessionId === sessionId && event.properties.session.items.length === 0),
    idle: (sessionId = ROOT, spaceId = CAPTURE.spaceId, directory = CAPTURE.directory) =>
      status(sessionId, 'idle', spaceId, directory),
    async reconnect() {
      await Promise.all([...statusListeners].map((listener) => listener({ type: 'connect', wasReady: true })));
    },
    async close() {
      try {
        for (const owner of owners) await owner.stop();
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await fs.rm(dataDir, { recursive: true, force: true });
      }
    },
  };
}
