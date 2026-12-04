import fs from 'node:fs/promises';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { OpenCode } from '@opencode/client';
import { createBotChatSessions } from './chat-sessions.js';
import { createBotConversationHttpGuard } from './conversation-http.js';
import { createBotArtifactExecution } from './artifacts-execution.js';
import { botDefinitionSchema, createBotsConfig } from './config.js';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createOpenChamberSessionService, registerOpenChamberSessionRoutes } from '../openchamber-sessions/routes.js';
import { createOpenChamberControlService } from '../openchamber-control/service.js';
import { registerOpenChamberControlRoutes } from '../openchamber-control/routes.js';
import { createPageAnswers } from '../openchamber-control/render-page.js';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import { createBotWorkSpaceInbox, registerBotWorkSpaceInboxRoutes } from './work-space-inbox.js';

export async function createWorkFixture({ separated = false, isolated = false, withSpace = false,
  childSendResult = (result) => result, childArchiveResult = (result) => result, archiveFails = false } = {}) {
  const root = await fs.mkdtemp('/tmp/opencode/bot-work-');
  const projects = ['alpha', 'beta', 'other'].map((id) => ({ id, path: path.join(root, id) }));
  await Promise.all(projects.map((project) => fs.mkdir(project.path)));
  if (withSpace) {
    const directory = projects.find((project) => project.id === 'beta').path;
    const git = (...args) => promisify(execFile)('git', ['-C', directory, ...args], {
      env: { ...process.env, GIT_MASTER: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    await git('init', '--initial-branch=main');
    await git('config', 'user.name', 'Fixture');
    await git('config', 'user.email', 'fixture@example.test');
    await git('remote', 'add', 'origin', 'https://github.com/fixture/repository.git');
    await fs.writeFile(path.join(directory, 'base.txt'), 'default branch\n');
    await git('add', 'base.txt');
    await git('-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture base');
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    await git('switch', '-c', 'feature');
    await fs.writeFile(path.join(directory, 'base.txt'), 'primary feature\n');
    await git('add', 'base.txt');
    await git('-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture feature');
  }
  const records = new Map();
  const messages = new Map();
  const prompts = [];
  const instructions = [];
  const spaceRequests = [];
  const hostRequests = [];
  const childSends = [];
  const childArchives = [];
  const childArchiveEvents = [];
  const spaceId = 'abcdef123456';
  const spaceDirectory = `/spaces/${spaceId}/workspace`;
  const spaces = [];
  const transfers = [];
  const deliveries = [];
  const active = {};
  const listeners = new Map();
  let wakeFailure = null;
  let sequence = 0;
  let afterCreate = async () => {};
  let onWorkPending = async () => {};
  const spacePages = createPageAnswers();
  const spaceInbox = createBotWorkSpaceInbox({ dataDir: path.join(root, 'space-child'),
    onPending: (event) => onWorkPending(event) });
  const upstream = express();
  upstream.use(express.json());
  const childRoutes = express();
  upstream.use(childRoutes);
  if (withSpace) registerBotWorkSpaceInboxRoutes(upstream, { inbox: spaceInbox, isInsideSpace: () => true });
  upstream.post('/api/openchamber/render/answer', (req, res) => {
    res.json(spacePages.answer(req.body));
  });
  upstream.use(async (req, res) => {
    const route = new URL(req.originalUrl, 'http://localhost').pathname;
    if (route === '/api/model') return res.json({ data: ['model', 'next'].map((id) =>
      ({ providerID: 'test', id, modelID: id, variants: [{ id: 'high' }] })) });
    if (route === '/api/agent') return res.json({ data: [{ id: 'plan', name: 'Plan', mode: 'primary' }] });
    if (route === '/api/config') return res.json({ data: [] });
    if (route === '/api/session/active') return res.json({ data: active });
    if (route === '/api/session' && req.method === 'POST') {
      const id = req.body.id ?? `ses_work${++sequence}`;
      const record = { ...req.body, id, time: { created: 1, updated: 1 } };
      records.set(id, record); messages.set(id, []);
      await afterCreate(record);
      return res.json({ data: record });
    }
    if (route === '/api/session') {
      const directory = req.query.directory;
      return res.json({ data: [...records.values()].filter((record) => !directory || record.location.directory === directory) });
    }
    const match = /^\/api\/(?:experimental\/)?session\/([^/]+)(.*)$/.exec(route);
    if (!match) return res.status(404).json({ error: route });
    const [, sessionId, suffix] = match;
    const record = records.get(sessionId);
    if (!record) return res.status(404).json({ _tag: 'SessionNotFoundError', sessionID: sessionId, message: 'Not found' });
    if (suffix === '/inbox') return res.json({ data: [] });
    if (suffix === '/message') return res.json({ data: messages.get(sessionId) ?? [], cursor: {} });
    if (suffix === '/prompt') {
      active[sessionId] = { type: 'busy' };
      prompts.push({ sessionId, ...req.body, permissionsAtPrompt: structuredClone(record.permissions) });
      const message = { id: `msg_prompt${++sequence}`, type: 'user', text: req.body.text, time: { created: Date.now() } };
      messages.get(sessionId).unshift(message);
      return res.json({ data: { id: message.id } });
    }
    if (suffix === '/synthetic') {
      if (req.body.metadata?.source === 'openchamber-session') {
        deliveries.push({ sessionId, ...req.body });
        listeners.get(sessionId)?.resolve(deliveries.at(-1));
      }
      return res.json({ data: { id: req.body.id ?? `msg_note${++sequence}` } });
    }
    if (suffix === '/model') { record.model = req.body.model; return res.status(204).end(); }
    if (suffix === '/agent') { record.agent = req.body.agent; return res.status(204).end(); }
    if (suffix.startsWith('/instructions/entries/') && req.method === 'PUT') {
      instructions.push({ sessionId, key: suffix.slice('/instructions/entries/'.length), value: req.body.value });
      return res.status(204).end();
    }
    if (suffix === '' && req.method === 'PATCH') {
      const { archived, ...patch } = req.body;
      if (archived === true && archiveFails) return res.status(503).json({ error: 'Archive unavailable' });
      Object.assign(record, patch);
      if (archived === true) record.time.archived = Date.now();
      if (archived === false) delete record.time.archived;
      return res.status(204).end();
    }
    if (suffix === '') return res.json({ data: record });
    return res.status(404).json({ error: route });
  });
  const server = await new Promise((resolve) => {
    const listening = upstream.listen(0, 'localhost', () => resolve(listening));
  });
  const baseUrl = `http://localhost:${server.address().port}`;
  const hostPeer = express();
  hostPeer.use((req, res, next) => {
    hostRequests.push({ method: req.method, path: req.path });
    const id = /^\/api\/session\/([^/]+)/.exec(req.path)?.[1];
    if (id && records.get(id)?.location.directory === spaceDirectory) return res.status(404).end();
    next();
  });
  hostPeer.use(upstream);
  const hostServer = await new Promise((resolve) => {
    const listening = hostPeer.listen(0, 'localhost', () => resolve(listening));
  });
  const hostBaseUrl = `http://localhost:${hostServer.address().port}`;
  const getSpacesHost = () => ({
    journey: {
      createBotSpace: async (input, { onAllocated, source, sourceDirectory }) => {
        transfers.push({ source, sourceDirectory, projectDirectory: input.projectDirectory });
        const id = (BigInt(`0x${spaceId}`) + BigInt(spaces.length)).toString(16);
        const item = { id, directory: `/spaces/${id}/workspace`, projectDirectory: input.projectDirectory,
          state: 'running', purpose: 'general', access: 'granted', accessFailures: [], grants: input.grants };
        await onAllocated(item);
        spaces.push(item);
        return item;
      },
      listSpaces: async () => spaces,
    },
    manager: { verify: async () => [] },
    dispatcher: { requestInside: (id, input) => new Promise((resolve, reject) => {
      spaceRequests.push({ id, method: input.method, path: input.path, directory: input.headers['x-opencode-directory'] });
      const req = httpRequest(baseUrl + input.path, { method: input.method, headers: input.headers }, resolve);
      req.on('error', reject);
      req.end(input.body);
    }) },
  });
  const clientFor = (directory) => OpenCode.make({ baseUrl: hostBaseUrl, headers: { 'x-opencode-directory': encodeURIComponent(directory) } });
  const projectConfigRuntime = createProjectConfigRuntime({ fsPromises: fs, path, projectsDirPath: path.join(root, 'projects') });
  const config = createBotsConfig({ projectConfigRuntime, dataDir: root });
  const definition = {
    id: 'bot', name: 'Test Bot', mission: 'Read the selected project.', isolated, projects: { alpha: 'read', beta: 'pr' },
  };
  if (withSpace) definition.space = { grants: [{ kind: 'login', provider: 'test' }] };
  await config.createDefinition(botDefinitionSchema.parse(definition), 0);
  const settings = { projects, defaultModel: 'test/model', defaultAgent: 'plan' };
  const common = {
    dataDir: root, buildOpenCodeUrl: (route) => `${hostBaseUrl}${route}`, getOpenCodeAuthHeaders: () => ({}),
    readSettingsFromDiskMigrated: async () => settings, sanitizeProjects: (value) => value,
  };
  const sessionService = createOpenChamberSessionService({
    ...common,
    validateDirectoryPath: async (directory) => ({ ok: true, directory }),
    resolveWorktreeTopLevel: async (directory) => ({ root: directory, prefix: '' }),
    getWorktreeBootstrapStatus: async () => ({ status: 'ready', phase: 'setup-ready' }),
  });
  if (withSpace) {
    const childOptions = {
      ...common, dataDir: path.join(root, 'space-child'), buildOpenCodeUrl: (route) => `${baseUrl}${route}`,
      readSettingsFromDiskMigrated: async () => ({ ...settings, projects: [] }),
      validateDirectoryPath: async (directory) => ({ ok: directory === spaceDirectory, directory }),
      resolveWorktreeTopLevel: async (directory) => ({ root: directory, prefix: '' }),
      onSessionArchived: (id, archivedAt) => childArchiveEvents.push({ id, archivedAt }),
    };
    const childService = createOpenChamberSessionService(childOptions);
    childRoutes.use('/api/openchamber/sessions/:sessionId/send', (req, res, next) => {
      childSends.push({ sessionId: req.params.sessionId, body: structuredClone(req.body) });
      const json = res.json.bind(res);
      res.json = (result) => json(childSendResult(result));
      next();
    });
    childRoutes.use('/api/openchamber/sessions/archive', (req, res, next) => {
      childArchives.push(structuredClone(req.body));
      const json = res.json.bind(res);
      res.json = (result) => json(childArchiveResult(result));
      next();
    });
    registerOpenChamberSessionRoutes(childRoutes, { ...childOptions, sessionService: childService });
  }
  const chatOptions = {
    dataDir: root, chatsDir: path.join(root, 'chats'), clientFor, separated,
    knowledge: { sync: async () => true }, assertStarted: () => {},
    readBot: async (id) => {
      const bot = (await config.readDefinitions(projects.map((project) => project.id))).definitions.find((bot) => bot.id === id);
      if (!bot) throw new Error('Bot not found');
      return bot;
    },
    resolveProject: async (id) => {
      const project = projects.find((project) => project.id === id);
      if (!project) throw new Error('Project not found');
      return project;
    },
    listProjects: async () => projects,
    select: async () => ({ providerID: 'test', modelID: 'model', agent: 'plan' }),
    readLegacyWork: async () => ({ items: [] }), takeOverAvailable: false,
  };
  if (withSpace) chatOptions.getSpacesHost = getSpacesHost;
  let chats = createBotChatSessions(chatOptions);
  sessionService.setDispatchAdmission((input) => chats.work.admitDispatch(input));
  const resultOptions = {
    ...common, quietMs: 1, globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    beforeWake: async (id) => {
      try { await chats.work.assertInference(id); }
      catch (error) { wakeFailure?.resolve(error); throw error; }
    },
  };
  if (withSpace) resultOptions.resolveSessionBackend = (id) => chats.work.dispatchBackend(id);
  const results = createDispatchResultsRuntime(resultOptions);
  const waits = new Map();
  const pendingWaits = new Map();
  const { capture: artifacts } = createBotArtifactExecution({
    dataDir: root,
    readSession: async (id) => records.get(id),
    updateMetadata: async () => {},
    resolveBinding: async () => { throw new Error('The legacy item inventory is not readable'); },
  });
  const serviceOptions = {
    ...common, sessionService, scheduledTaskService: {}, dispatchResults: results, artifacts,
    admitBotControl: (input) => chats.work.admit(input),
    canRecoverPage: async (id) => !await chats.work.read(id),
    onPageWaitChange: (change) => {
      if (change.type === 'waiting') {
        pendingWaits.set(change.sessionId, change);
        waits.get(change.sessionId)?.resolve(change);
      } else pendingWaits.delete(change.sessionId);
    },
    readPendingRequests: () => Object.fromEntries([...pendingWaits].map(([id, page]) => [id, { pages: [page], forms: [], permissions: [] }])),
  };
  if (withSpace) serviceOptions.answerPlacedPage = (answer) => chats.work.answerPlacedPage(answer);
  const service = createOpenChamberControlService(serviceOptions);
  const app = express();
  const guard = createBotConversationHttpGuard({
    runtime: { isConversationSession: async () => false }, assertStarted: () => {},
    admitWorkSession: (input) => chats.work.admitNative(input),
    readWorkSession: (id) => chats.work.read(id),
  });
  app.use(guard);
  registerOpenChamberControlRoutes(app, { controlService: service });
  app.get('/api/spaces/:spaceId/session/:sessionId', (req, res) => {
    res.json({ id: req.params.sessionId, spaceId: req.params.spaceId });
  });
  app.post('/api/session/:sessionId/prompt', express.json(), async (req, res) => {
    const result = await clientFor(records.get(req.params.sessionId).location.directory).session.prompt({ sessionID: req.params.sessionId, ...req.body });
    res.json(result);
  });
  app.post(['/api/session/:sessionId/compact', '/api/experimental/session/:sessionId/skill'], (_req, res) => res.status(204).end());
  app.post(['/api/session/:sessionId/move', '/api/openchamber/sessions/:sessionId/metadata'], (_req, res) => res.status(204).end());
  app.patch('/api/session/:sessionId', (_req, res) => res.status(204).end());
  const call = (callerSessionId, action, input, options = {}) => service.execute(action, input,
    records.get(callerSessionId)?.location.directory, { contextSessionId: callerSessionId, callerSessionId, ...options });
  return {
    root, projects, records, prompts, deliveries, instructions, config, spaceId, spaceDirectory, spaceRequests, spacePages, spaceInbox,
    hostRequests, childSends, messages, childArchives, childArchiveEvents, transfers, childRoutes, spaces, active,
    get chats() { return chats; }, service, sessionService, results, app, call,
    reopen: () => { chats = createBotChatSessions(chatOptions); },
    waitForWakeFailure: () => { wakeFailure = Promise.withResolvers(); return wakeFailure.promise; },
    onCreate: (callback) => { afterCreate = callback; },
    onWorkPending: (callback) => { onWorkPending = callback; },
    waitForPage: (id) => { const next = Promise.withResolvers(); waits.set(id, next); return next.promise; },
    complete: (sessionId, text, parentSessionId) => {
      delete active[sessionId];
      const next = Promise.withResolvers(); listeners.set(parentSessionId, next);
      const idleId = `idle_${++sequence}`;
      const controller = new AbortController();
      const changes = fs.watch(root, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      // A delivered HTTP response precedes the collector's final persistence.
      const persisted = (async () => {
        for await (const change of changes) {
          if (change.filename !== 'dispatch-results.json') continue;
          const saved = JSON.parse(await fs.readFile(path.join(root, change.filename), 'utf8'));
          const entry = saved.entries.find((item) => item.sessionId === sessionId && item.parentSessionId === parentSessionId);
          if (!entry || entry.afterIdleId === idleId && !entry.messageId) return;
        }
      })();
      messages.get(sessionId).unshift(
        { id: idleId, type: 'idle', outcome: 'succeeded', time: { created: Date.now() + 1 } },
        { id: `msg_answer${sequence}`, type: 'assistant', content: [{ type: 'text', text }], time: { created: Date.now() } });
      const backendId = records.get(sessionId).location.directory === spaceDirectory ? spaceId : undefined;
      void results.processPayload({ type: 'session.status', properties: { sessionID: sessionId, status: { type: 'idle' } } }, backendId);
      return Promise.all([next.promise, persisted]).then(([delivery]) => delivery).finally(() => controller.abort());
    },
    editBot: async (edit) => {
      const snapshot = await config.readDefinitions(projects.map((project) => project.id));
      await config.saveDefinitions(snapshot.definitions.map((bot) => ({ ...bot, ...edit })), snapshot.revision);
    },
    close: async () => {
      await results.stop();
      for (const id of pendingWaits.keys()) service.releaseAnswerWaits(id);
      await results.flush();
      await new Promise((resolve, reject) => hostServer.close((error) => error ? reject(error) : resolve()));
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
