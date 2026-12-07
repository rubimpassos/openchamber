import express from 'express';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { expect, vi } from 'vitest';
import { fixture } from './split-main-http.test-support.js';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { registerSessionGoalRoutes } from '../session-goal/routes.js';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';

export async function open({ withHub = true, splitMain = true } = {}) {
  const signals = new EventEmitter();
  const events = createGlobalMessageStreamHub({
    buildOpenCodeUrl: () => { throw new Error('No host event upstream'); },
    getOpenCodeAuthHeaders: () => ({}), deltaCoalesceWindowMs: 0,
  });
  cleanups.push(() => events.stop());
  events.subscribeEvent((event) => signals.emit('native', event), { spaces: true });
  const messages = new Map();
  const warnings = [];
  let f;
  const configureChild = (app) => {
    const goals = express.Router();
    goals.use(express.json());
    registerSessionGoalRoutes(goals);
    app.use('/api/goals', (req, res, next) => {
      const previous = req.url;
      req.url = `/api/goals${req.url}`;
      goals(req, res, (error) => { req.url = previous; next(error); });
    });
    app.get('/api/config/settings', (_req, res) => res.json({}));
    app.get('/api/model', (_req, res) => res.json({ data: [{
      id: 'chosen', modelID: 'upstream', providerID: 'catalog', enabled: true,
      limit: { context: 64_000, output: 4_000 },
    }] }));
    app.get('/api/agent/title', (_req, res) => res.json({ data: { model: null } }));
    app.get('/api/model/default', (_req, res) => res.json({ data: { id: 'chosen', providerID: 'catalog' } }));
    app.get('/api/experimental/job', (_req, res) => res.json({ data: [] }));
    app.get('/api/shell', (_req, res) => res.json({ data: [] }));
    app.post('/api/experimental/generate/text', express.json(), (_req, res) => res.json({
      data: { text: '{"all_done":true,"remaining":false,"needs_user":false}' },
    }));
    app.get('/api/message-queue', (_req, res) => res.json({ revision: 0, sessions: [] }));
    app.get('/api/session/active', (_req, res) => res.json({ data: f.state.active }));
    app.get('/api/session/:id', (req, res) => {
      const session = f.state.sessions.get(req.params.id);
      res.status(session ? 200 : 404).json({ data: session });
    });
    for (const field of ['model', 'agent']) app.post(`/api/session/:id/${field}`, express.json(), (req, res) => {
      f.state.sessions.get(req.params.id)[field] = req.body[field];
      res.sendStatus(204);
    });
    app.post('/api/session/:id/interrupt', (req, res) => {
      const interrupted = f.state.active[req.params.id] !== undefined;
      delete f.state.active[req.params.id];
      res.json({ interrupted });
    });
    app.get('/api/session/:id/message', (req, res) => res.json({ data: messages.get(req.params.id) ?? [], cursor: {} }));
    app.post('/api/session/:id/synthetic', express.json(), (_req, res) => res.sendStatus(204));
    app.post('/api/session/:id/prompt', express.json(), (req, res) => {
      const message = { ...req.body, sessionID: req.params.id, type: 'user', time: { created: Date.now() },
        payload: { text: req.body.text }, delivery: 'queue' };
      messages.set(req.params.id, [...messages.get(req.params.id) ?? [], message]);
      f.state.active[req.params.id] = { type: 'busy' };
      res.json({ data: message });
    });
  };
  f = await fixture({
    spaces: true, splitMain, workQueueHub: withHub ? events : undefined,
    onBroadcast: (event) => signals.emit('queue', event),
    logger: { warn: (...args) => { warnings.push(args); signals.emit('warning', args); } },
    spaceOptions: { capturedRequests: true, configureChild },
  });
  if (!splitMain) return { ...f, events };
  await f.updateBot((bot) => ({ ...bot, projects: { [f.project.id]: 'read' } }));
  const { outcome } = await f.start({ prompt: 'Explain the calculator.' });
  await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: null });
  await f.host.splitMain.drain();
  const { value, error } = await outcome;
  expect(error).toBeUndefined();
  await f.results.stop();
  const sessionId = value.sessionId;
  let sequence = 0;
  const next = (name, accept) => new Promise((resolve) => {
    const listener = (event) => {
      if (!accept(event)) return;
      signals.off(name, listener); resolve(event);
    };
    signals.on(name, listener);
  });
  const queue = (suffix = '', options = {}) => f.request(
    `/api/spaces/${f.space.id}/message-queue/sessions/${sessionId}${suffix}`,
    { method: 'GET', directory: f.space.directory, ...options },
  );
  const readGoal = () => f.request(`/api/spaces/${f.space.id}/session/${sessionId}`, {
    method: 'GET', directory: f.space.directory,
  });
  const enqueue = () => queue('/items', { method: 'POST', body: {
    directory: f.space.directory, item: {
      content: 'Verify calculator addition.', text: 'Verify calculator addition.', context: [], attachments: [],
      sendConfig: { providerID: 'catalog', modelID: 'chosen' }, goal: { tokenBudget: 123 },
    },
  } });
  const idle = async () => {
    delete f.state.active[sessionId];
    events.injectEvent({ directory: f.space.directory, spaceId: f.space.id, payload: {
      id: `split-queue-${++sequence}`, type: 'session.execution.succeeded', created: Date.now(),
      data: { sessionID: sessionId }, durable: { aggregateID: sessionId, seq: sequence },
    } });
    await vi.advanceTimersByTimeAsync(500);
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return { ...f, events, warnings, messages, sessionId, queue, readGoal, enqueue, idle, next };
}

export const settled = (event) => event.type === 'openchamber:message-queue.updated'
  && event.properties.session.sendingId === null;

export async function deliver(f) {
  expect((await f.enqueue()).status).toBe(200);
  const sent = f.next('queue', settled);
  await f.idle();
  await sent;
}
