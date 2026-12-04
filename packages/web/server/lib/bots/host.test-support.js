import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createScheduledTasksRuntime } from '../scheduled-tasks/runtime.js';
import { createNotificationCenterRuntime, createNotificationCenterPersistence } from '../notifications/center.js';
import { createMessageQueueRuntime } from '../message-queue/runtime.js';
import { createBotsHost } from './host.js';
import { botGit } from './production-git.js';

/** Real composition, persistence, routes and queues with controlled inference HTTP. */
export async function createHostFixture({ fetchImpl, policyOptions, getSpaceArchive, getSpacesHost = () => null, repositoryFixture, executionServices, splitMain,
  workQueueHub, onBroadcast, logger = { warn() {} } } = {}) {
  const root = repositoryFixture?.root ?? await fs.mkdtemp('/tmp/opencode/bots-host-');
  const dataDir = repositoryFixture?.dataDir ?? path.join(root, 'data');
  const project = repositoryFixture?.project ?? { id: 'project', path: path.join(root, 'repository') };
  if (!repositoryFixture) {
    await fs.mkdir(project.path);
    await botGit(project.path, ['init', '--quiet', '--initial-branch=main']);
    await botGit(project.path, ['-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'Fixture']);
    await botGit(project.path, ['remote', 'add', 'origin', 'https://github.com/fixture/repository.git']);
  }
  const records = new Map();
  const calls = { http: [], knowledge: [], alerts: [], events: [], modes: [], synthetics: [] };
  const state = { active: {}, output: null, projects: [project] };
  const upstream = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://inference.test');
    calls.http.push({ method: req.method, path: url.pathname });
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/api/session/active') return res.end(JSON.stringify({ data: state.active }));
    if (url.pathname === '/api/session') return res.end(JSON.stringify({ data: [], cursor: {} }));
    if (url.pathname.endsWith('/message')) {
      const conversation = records.get(url.pathname.split('/')[3])?.metadata?.openchamber?.automation?.role === 'conversation';
      const messages = state.output === null || conversation ? [] : [
        { id: 'idle_fixture', type: 'idle', outcome: 'succeeded', time: { created: Date.now() } },
        { id: 'msg_fixture', type: 'assistant', content: [{ type: 'text', text: JSON.stringify(state.output) }],
          tokens: { input: 3, output: 2, reasoning: 1, cache: { read: 4, write: 5 } }, time: { created: Date.now(), completed: Date.now() } },
      ];
      return res.end(JSON.stringify({ data: messages, cursor: {} }));
    }
    return res.end(JSON.stringify({ data: records.get(url.pathname.split('/').at(-1)) ?? [] }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const buildOpenCodeUrl = (route) => `http://127.0.0.1:${upstream.address().port}${route}`;
  const projectConfigRuntime = createProjectConfigRuntime({ fsPromises: fs, path, projectsDirPath: path.join(dataDir, 'projects') });
  const broadcast = (event) => { calls.events.push(event); onBroadcast?.(event); };
  const center = createNotificationCenterRuntime({ persistence: createNotificationCenterPersistence({ dataDir }), broadcast, saveDelayMs: 0 });
  let host;
  const queue = createMessageQueueRuntime({ dataDir, buildOpenCodeUrl, getOpenCodeAuthHeaders: () => ({}),
    globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    assertBotDispatch: (input) => host.assertDispatch(input), broadcastGlobalUiEvent: broadcast });
  const scheduler = createScheduledTasksRuntime({ projectConfigRuntime, listProjects: async () => state.projects,
    buildOpenCodeUrl, getOpenCodeAuthHeaders: () => ({}), runBot: (...args) => host.runScheduled(...args), logger: { info() {}, warn() {} } });
  const knowledge = { sync: async (...args) => { calls.knowledge.push(args); return true; }, collect: async () => ({
    notes: [], plans: [], memory: { enabled: false, complete: true, global: [], project: [] },
  }) };
  const client = { session: {
    get: async ({ sessionID }) => ({ data: records.get(sessionID) }),
    create: async (input) => { const id = input.id ?? `ses_native_${records.size}`;
      const info = { ...input, id }; records.set(id, info); return info; },
    update: async () => {},
    interrupt: async ({ sessionID }) => { delete state.active[sessionID]; },
    synthetic: async (input) => { calls.synthetics.push(input); return { id: input.id }; },
    prompt: async (input) => ({ id: input.id }),
    command: async () => {},
    switchModel: async ({ sessionID, model }) => { records.get(sessionID).model = model; },
    switchAgent: async ({ sessionID, agent }) => { records.get(sessionID).agent = agent; },
  }, message: { list: async ({ sessionID }) => (await fetch(buildOpenCodeUrl(`/api/session/${sessionID}/message`))).json() } };
  const sessionService = {
    sessionArchive: { isArchived: async () => false },
    create: async (input, options) => {
      const id = `ses_discovery_${records.size}`;
      records.set(id, { id, location: { directory: input.directory }, metadata: options.metadata });
      await options.onSessionCreated({ sessionId: id, directory: input.directory });
      return { sessionId: id, directory: input.directory };
    },
    send: async (sessionId) => { state.active[sessionId] = { type: 'running' }; return { promptDispatched: true }; },
  };
  const buildHost = () => createBotsHost({ dataDir, projectsDir: path.join(dataDir, 'projects'), projectConfigRuntime, fetchImpl, policyOptions,
    scheduledTasksRuntime: scheduler, listProjects: async () => state.projects, resolveProject: async () => project,
    sessionService, readOnlySessionService: sessionService, clientFor: () => client,
    permissionAutoAcceptRuntime: { setSessionPolicy: async (...args) => { calls.modes.push(args); } },
    sessionKnowledgeRuntime: knowledge, readSessionDefaults: async () => ({ providerID: 'fixture', modelID: 'model' }),
    buildOpenCodeUrl, getOpenCodeAuthHeaders: () => ({}), getSpacesHost, getSpaceArchive, messageQueueRuntime: queue,
    notificationCenter: center, notify: async (payload) => { calls.alerts.push(payload); }, broadcast,
    getFixLoopRuntime: () => ({ createBotWatch: async () => {}, stopBotWatch: async () => {} }), logger,
    executionServices, splitMain, workQueueHub });
  host = buildHost();
  const app = express();
  host.registerRoutes(app);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const baseUrl = `${origin}/api/projects/project/bots`;
  const request = async (route = '', method = 'GET', body, base = baseUrl) => {
    const options = { method };
    if (body) {
      options.headers = { 'content-type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(base + route, options);
    return { status: response.status, body: await response.json() };
  };
  const requestApi = (route, method, body) => request(route, method, body, `${origin}/api`);
  // Saves the global bot list at its current revision, giving each bot full access to the fixture project.
  const saveBots = async (definitions) => {
    const current = await requestApi('/bots');
    if (current.status !== 200) return current;
    return requestApi('/bots', 'PUT', { definitions: definitions.map((bot) => ({ projects: { project: 'merge' }, ...bot })), expectedRevision: current.body.revision });
  };
  return { host, buildHost, request, requestApi, saveBots, calls, state, records, root, dataDir, project, center, projectConfigRuntime, scheduler,
    async close() {
      await host.stop(); scheduler.stop(); queue.stop(); await queue.flush(); await center.stop();
      for (const entry of [server, upstream]) { entry.closeAllConnections(); await new Promise((resolve) => entry.close(resolve)); }
      await fs.rm(root, { recursive: true, force: true });
    } };
}
