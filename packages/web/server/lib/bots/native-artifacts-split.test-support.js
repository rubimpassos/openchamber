import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import express from 'express';
import { expect } from 'vitest';
import { fixture as splitFixture } from './host-split.test-support.js';
import { cleanups, serve } from '../agent-server/bot-service-main.test-support.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createSpaceDispatcher } from '../spaces/dispatcher.js';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { registerRenderPageAnswerRoute } from '../openchamber-control/routes.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { BOT_WORK_SPACE_INBOX_ROUTE } from './work-space-inbox.js';
import { NATIVE_ARTIFACT_SPACE_ROUTE } from './native-artifacts-space.js';
import { botSpaceFetch } from './isolated-transport.js';
import { createBotsConfig } from './config.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';

/** Acknowledged split main and actual Space work creation, with controlled checkout and SDK wire peers. */
export async function splitArtifactFixture(access = 'pr') {
  const f = await splitFixture({ withWorkInbox: true });
  f.h.state.projects = f.projects;
  const checkout = path.join(f.root, 'controlled-checkout');
  await fs.mkdir(checkout);
  f.bot.projects[f.project.id] = access;
  f.bot.artifacts = [{ id: 'result', label: 'Calculator result' }];
  await f.updateBot(() => f.bot);
  const reply = f.controls.reply;
  f.controls.reply = (operation, input) => operation.startsWith('native-checkout-')
    ? { directory: checkout, source: { kind: 'native-bot-checkout', projectDirectory: f.project.path,
      projectId: input.projectId, botId: input.owner.botId, sessionId: input.owner.sessionId } }
    : reply(operation, input);
  await f.host.start();
  await f.host.splitMain.drain();
  const { outcome } = await f.start({ prompt: 'Show the calculator result.' });
  await f.host.wakeMain(f.main.sessionId, { origin: 'agent', spaceId: null });
  await f.host.splitMain.drain();
  const { value: root, error } = await outcome;
  expect(error).toBeUndefined();
  expect(root.promptDispatched).toBe(true);
  await f.results.stop();

  const origin = { sessionId: root.sessionId, messageId: 'msg_split_calculator', callId: 'call_split_calculator' };
  const content = ' <p>2 + 3 = 5</p> ';
  const input = { action: 'render.page', html: content, title: 'Calculator result', artifactFor: 'result', awaitAnswer: true };
  const message = { id: origin.messageId, type: 'assistant', agent: 'build',
    model: { id: 'chosen', providerID: 'catalog' }, time: { created: 90 },
    content: [{ type: 'tool', id: origin.callId, name: 'openchamber_render', time: { created: 100, ran: 101 },
      state: { status: 'running', input, metadata: {} } }] };
  const state = Object.assign(f.state, { events: true, waiting: Promise.withResolvers(), collection: Promise.resolve(),
    beforeRequest: async () => {}, pulls: [], sourceReads: [], failure: Promise.withResolvers() });
  const auth = createUiAuth({ password: 'disposable-split-child' });
  cleanups.push(() => auth.dispose());
  const app = express();
  app.post('/auth/session', express.json(), auth.handleSessionCreate);
  app.use('/api', auth.requireAuth);
  f.child.registerRoutes(app);
  const client = createOpenCodeClient({ baseUrl: 'http://space.invalid', directory: root.directory,
    fetchImpl: botSpaceFetch(f.getSpacesHost(), f.space.id) });
  const control = createOpenChamberControlService({
    readSettingsFromDiskMigrated: async () => ({}), sanitizeProjects: () => [],
    buildOpenCodeUrl: (route) => `http://space.invalid${route}`, getOpenCodeAuthHeaders: () => ({}),
    sessionService: {}, scheduledTaskService: {}, createClient: () => client,
    admitBotControl: f.child.admitControl, nativeArtifacts: f.child.nativeArtifacts, artifacts: f.child.artifacts.capture,
    onPageWaitChange: (change) => { if (change.type === 'waiting') state.waiting.resolve(); },
  });
  registerRenderPageAnswerRoute(app, control.answerPage);
  const peer = await serve(app);
  const dispatcher = createSpaceDispatcher({ transport: {
    listSpaceIds: async () => ({ ids: [f.space.id], failure: null }),
    readToken: async () => 'disposable-split-child',
    connect: async () => net.connect({ host: '127.0.0.1', port: Number(new URL(peer.origin).port) }),
  } });
  cleanups.push(() => dispatcher.close());
  const spaces = f.getSpacesHost();
  const requestInside = spaces.dispatcher.requestInside;
  spaces.dispatcher.requestInside = async (spaceId, request) => {
    state.sourceReads.push(request.path);
    if (request.path.startsWith(NATIVE_ARTIFACT_SPACE_ROUTE)) {
      state.pulls.push({ spaceId, path: request.path });
      await state.beforeRequest();
    }
    if (request.path.startsWith(BOT_WORK_SPACE_INBOX_ROUTE) || request.path.startsWith(NATIVE_ARTIFACT_SPACE_ROUTE)
      || request.path === '/api/openchamber/render/answer') return dispatcher.requestInside(spaceId, request);
    if (request.path === `/api/session/${root.sessionId}/message/${origin.messageId}`
      || request.path === `/api/session/${root.sessionId}/inbox`) {
      const response = Object.assign(new http.IncomingMessage(new net.Socket()), {
        statusCode: 200, complete: true, headers: { 'content-type': 'application/json' },
      });
      response.push(Buffer.from(JSON.stringify({ data: request.path.endsWith('/inbox') ? [] : message })));
      response.push(null);
      return response;
    }
    return requestInside(spaceId, request);
  };
  const fallback = async () => { throw new Error('Artifact admission cannot create other work'); };
  f.state.onWorkPending = (sessionId) => {
    const marker = f.state.sessions.get(sessionId).metadata?.openchamber;
    if (marker?.botArtifactCaptured) {
      if (state.events) state.collection = f.host.processPayload({ type: 'session.updated', properties: {
        sessionID: sessionId, info: { id: sessionId, metadata: { openchamber: { botArtifactCaptured: marker.botArtifactCaptured } } },
      } }, { spaceId: f.space.id });
    } else {
      state.collection = f.host.pullWorkDelegation(f.space.id, sessionId, fallback);
    }
    void state.collection.catch((error) => state.failure.resolve(error));
  };
  const managed = createAgentToolRuntime({ crypto, fsPromises: fs, path, instanceDir: path.join(f.root, 'space-child'),
    getActivePort: () => null, executeAction: control.execute, resolveSessionDirectory: async () => root.directory });
  const cancellation = new AbortController();
  cleanups.push(() => cancellation.abort());
  const startRender = () => managed.execute({ tool: 'openchamber_render', input,
    sessionID: root.sessionId, messageID: origin.messageId, callID: origin.callId }, { signal: cancellation.signal });
  const wait = (pending) => Promise.race([state.waiting.promise, state.failure.promise.then((error) => { throw error; }), pending.then((result) => {
    throw new Error(`Render ended before its ordinary page wait: ${JSON.stringify(result)}`);
  })]);
  const answer = () => control.answerPage({ sessionId: root.sessionId, callId: origin.callId,
    summary: 'Use 5', data: { selected: 5 } });
  const config = createBotsConfig({ dataDir: f.dataDir, projectConfigRuntime: f.h.projectConfigRuntime });
  const readBot = async (id) => (await config.readDefinitions(f.projects.map((project) => project.id)))
    .definitions.find((bot) => bot.id === id);
  const placement = createBotWorkSpacePlacement({
    dataDir: f.dataDir, getSpacesHost: f.getSpacesHost, nativeCheckouts: f.host.splitMain.nativeCheckouts,
  });
  const work = createBotWorkSessions({ ...f.workOptions, spacePlacement: placement, readBot,
    mainFor: (id) => f.host.splitMain.mainFor(id) });
  const authorityFor = (factory = createNativeArtifactOriginAuthority, sessionId = root.sessionId) => factory({
    dataDir: f.dataDir, sessionId, work, placement, readBot,
    admitMainSession: (id) => f.host.splitMain.admitMainSession(id),
  });
  const mountRead = async (host = f.host) => {
    const app = express();
    app.post('/auth/session', express.json(), auth.handleSessionCreate);
    app.use('/api', auth.requireAuth);
    host.registerRoutes(app);
    const peer = await serve(app);
    const login = await fetch(`${peer.origin}/auth/session`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'disposable-split-child' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return (route) => fetch(peer.origin + route, { headers: { cookie } });
  };
  return { ...f, root, directory: f.root, origin, content, state, message, checkout, startRender, wait, answer, authorityFor, mountRead };
}
