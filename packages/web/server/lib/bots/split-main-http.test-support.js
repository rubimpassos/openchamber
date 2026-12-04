import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { fixture as hostFixture } from './host-split.test-support.js';
import { cleanups, serve } from '../agent-server/bot-service-main.test-support.js';
import { createFrontDoor, frontDoorRequestGate } from '../agent-server/front-door.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { registerBotConversationGuards } from './conversation-queue.js';
import { spaceRoutes } from './split-work-http.test-support.js';
import { createPageAnswers } from '../openchamber-control/render-page.js';
import { registerRenderPageAnswerRoute } from '../openchamber-control/routes.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { isString } from '../shared/guards.js';

export async function fixture({ spaces = false, nativeCheckout = false, pageAnswers = false, nativeWork = false,
  start = true, splitMain = true, frontDoorFactory = createFrontDoor } = {}) {
  const f = await hostFixture({ nativeCheckout, splitMain });
  if (start) {
    await f.host.start();
    await f.host.splitMain?.drain();
  }
  const turns = new Map();
  const raw = [];
  const native = express();
  const agentPages = createPageAnswers();
  const agentPageRequests = [];
  registerRenderPageAnswerRoute(native, async (input) => {
    agentPageRequests.push(input);
    return agentPages.answer(input);
  });
  native.post('/api/session/:id/prompt', express.raw({ type: 'application/json' }), (req, res) => {
    raw.push(req.body.toString());
    const body = JSON.parse(req.body.toString());
    turns.set(req.params.id, [...turns.get(req.params.id) ?? [], body]);
    f.sessions.get(req.params.id).running = true;
    res.json({ data: { id: body.id } });
  });
  for (const action of ['model', 'agent', 'command', 'view']) {
    native.post(`/api/session/:id/${action}`, express.json(), (req, res) => {
      const session = f.sessions.get(req.params.id);
      session[action] = req.body[action] ?? req.body;
      res.sendStatus(204);
    });
  }
  native.post('/api/session/:id/interrupt', (_req, res) => {
    const session = f.sessions.get(_req.params.id);
    const interrupted = session.running === true;
    session.running = false;
    res.json({ data: { interrupted } });
  });
  native.delete('/api/session/:id', (req, res) => { f.sessions.delete(req.params.id); res.sendStatus(204); });
  native.use(f.nativeApp);
  const nativePeer = await serve(native);
  if (nativeWork) {
    const clientFor = f.deps.clientFor;
    f.deps.clientFor = (directory) => directory === f.project.path
      ? createOpenCodeClient({ baseUrl: nativePeer.origin, directory }) : clientFor(directory);
    native.get('/api/model', (_req, res) => res.json({ data: [
      { providerID: 'catalog', id: 'chosen', modelID: 'upstream', variants: [{ id: 'high' }] },
    ] }));
    native.get('/api/agent', (_req, res) => res.json({ data: [{ id: 'build', mode: 'primary' }] }));
    native.get('/api/config', (_req, res) => res.json({ data: [] }));
  }
  f.agentApp.use(createProxyMiddleware({ target: nativePeer.origin, changeOrigin: true }));
  const auth = createUiAuth({ password: 'controlled-owner-password' });
  const app = express();
  app.use(frontDoorRequestGate);
  app.post('/auth/session', express.json(), auth.handleSessionCreate);
  app.use('/api', auth.requireAuth);
  registerBotConversationGuards(app, () => f.host, () => f.upstream.json('/api/message-queue'));
  const space = spaces ? await spaceRoutes(f) : null;
  const frontDoorOptions = {
    upstream: f.upstream, getSpacesHost: () => space, hub: {},
    uiAuthController: auth, isRequestOriginAllowed: () => true,
  };
  if (pageAnswers) frontDoorOptions.answerPlacedPage = (answer) => f.host.answerPlacedPage(answer);
  const door = frontDoorFactory(frontDoorOptions);
  app.use(door.middleware);
  f.host.registerRoutes(app);
  const owner = await serve(app);
  cleanups.push(async () => { await f.host.stop(); door.close(); auth.dispose(); });
  const login = await fetch(`${owner.origin}/auth/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'controlled-owner-password' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const request = (route, { method = 'POST', body, directory = f.main.directory, headers = {}, authenticated = true } = {}) => {
    const requestHeaders = {};
    if (authenticated) requestHeaders.cookie = cookie;
    requestHeaders['content-type'] = 'application/json';
    if (directory !== null) {
      requestHeaders['x-opencode-directory'] = encodeURIComponent(directory);
      requestHeaders['x-opencode-directory-encoding'] = 'uri';
    }
    const init = { method, headers: { ...requestHeaders, ...headers } };
    if (body !== undefined) init.body = isString(body) ? body : JSON.stringify(body);
    return fetch(`${owner.origin}${route}`, init);
  };
  return { ...f, request, turns, raw, spaceRaw: space?.raw,
    spacePages: space?.pagesFor, pageRequests: space?.pageRequests, agentPages, agentPageRequests,
    origin: owner.origin, cookie };
}
