import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture as serviceFixture, cleanups } from '../agent-server/bot-service-main.test-support.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { createBotExecutionOwner } from './agent-execution-owner.js';
import { createBotMainExecutionHandlers } from './agent-execution-main.js';
import { createBotMainCreateInbox } from './main-create-inbox.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createSplitBotOwner } from './split-owner.js';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import { createSplitBotHost } from './host-split.js';
import { createSplitBotResults } from './split-results.js';

export async function fixture({ integratedResults = false } = {}) {
  const f = await serviceFixture();
  const project = { id: 'work', path: path.join(f.root, 'work') };
  await fs.mkdir(project.path);
  await fs.mkdir(path.join(project.path, '.opencode/snippet'), { recursive: true });
  await fs.writeFile(path.join(project.path, '.opencode/snippet/context.md'), 'Agent context');
  const projects = [f.project, project];
  const settings = { projects: [...projects], defaultModel: 'test/model', defaultAgent: 'build' };
  f.bot.projects[project.id] = 'read';
  f.deps.clientFor = (directory) => createOpenCodeClient({ baseUrl: f.nativeOrigin, directory });
  f.deps.readSettings = async () => settings;
  await f.restart();
  /** @type {Array<{sessionId: string, permissions: Array<{action: string, resource: string, effect: string}>}>} */
  const prompts = [];
  /** @type {unknown[]} Controlled native message-page records; the collector parses them. */
  const messages = [];
  const state = { prompts, calls: [], spaces: new Set(), claimWorkIds: false,
    afterModel: async () => {}, beforeRequest: async () => {}, beforeWorkProjects: async () => {},
    acknowledge: true, dropPrompt: false, active: {}, messages, resultReads: [] };
  const directory = (req) => decodeURIComponent(req.get('x-opencode-directory') ?? '');
  f.nativeApp.get('/api/model', (_req, res) => res.json({ data: [
    { providerID: 'test', id: 'model', modelID: 'model', variants: [{ id: 'small' }] },
  ] }));
  f.nativeApp.get('/api/agent', (_req, res) => res.json({ data: [{ id: 'build', mode: 'primary' }] }));
  f.nativeApp.get('/api/config', (_req, res) => res.json({ data: [] }));
  f.nativeApp.all('/api/session/:id/model', async (req, res) => {
    f.sessions.get(req.params.id).model = req.body.model;
    await state.afterModel();
    res.sendStatus(204);
  });
  f.nativeApp.all('/api/session/:id/agent', (req, res) => {
    f.sessions.get(req.params.id).agent = req.body.agent;
    res.sendStatus(204);
  });
  f.nativeApp.post('/api/session/:id/prompt', (req, res) => {
    state.prompts.push({ sessionId: req.params.id, ...req.body, directory: directory(req),
      permissions: structuredClone(f.sessions.get(req.params.id).permissions) });
    state.active[req.params.id] = { type: 'running' };
    if (state.dropPrompt) return res.destroy();
    return res.json({ data: state.acknowledge ? { id: req.body.id } : {} });
  });
  f.agentApp.get('/api/session/active', (_req, res) => res.json({ data: state.active }));
  f.agentApp.get('/api/session/:id/message', (req, res) => {
    state.resultReads.push({ sessionId: req.params.id, directory: directory(req), query: req.query });
    res.json({ data: state.messages, cursor: {} });
  });
  f.agentApp.get('/api/session/:id', (req, res) => {
    const info = f.sessions.get(req.params.id);
    res.status(info ? 200 : 404).json(info ? { data: info } : { message: 'Missing native calculator' });
  });
  const execution = createBotExecutionOwner(f.deps);
  cleanups.push(async () => { await execution.gateway.stop(); await execution.artifacts.capture.flush(); });
  let announced = Promise.withResolvers();
  const inbox = createBotMainCreateInbox(execution, { onPending: () => announced.resolve() });
  const handlers = createBotMainExecutionHandlers(execution, inbox);
  f.controls.reply = (operation, input) => operation.startsWith('main-create-')
    ? handlers[operation](input) : f.execution.execute(operation, input);
  const upstream = { origin: f.upstream.origin, fetch: f.upstream.fetch, request: async (input) => {
    const operation = input.path.split('/').at(-1);
    const body = JSON.parse(input.body);
    state.calls.push({ operation, body });
    await state.beforeRequest(operation, body, input.signal);
    input.signal?.throwIfAborted();
    return f.upstream.request(input);
  } };
  const dataDir = path.join(f.root, 'owner');
  let owner;
  let work;
  let results = integratedResults ? undefined : createDispatchResultsRuntime({
    dataDir, globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    buildOpenCodeUrl: () => { throw new Error('No front-door OpenCode'); }, getOpenCodeAuthHeaders: () => ({}),
    resolveSessionBackend: (id) => work.dispatchBackend(id),
  });
  if (results) { const ordinary = results; cleanups.push(() => ordinary.stop()); }
  const build = () => {
    work = createBotWorkSessions({
      dataDir, separated: true, assertStarted: () => {}, mainFor: (id) => owner.mainFor(id),
      readBot: async () => f.bot, resolveProject: async () => project,
      listProjects: async () => { await state.beforeWorkProjects(); return projects; },
      clientFor: () => { throw new Error('No owner session transport'); },
    });
    const options = {
      dataDir, upstream, work, readBot: async () => f.bot,
      listProjects: async () => projects, select: async () => f.request.capture.selection,
      isSpaceSession: (id) => state.spaces.has(id) || state.claimWorkIds && id !== main.sessionId,
    };
    owner = integratedResults ? createSplitBotHost({ ...options, results: (owners) => {
      results = createSplitBotResults({ ...owners, dataDir }); return results;
    } }) : createSplitBotOwner({ ...options, results });
    const current = owner;
    cleanups.push(() => current.stop());
    return owner;
  };
  build();
  const main = await owner.ensure(f.bot.id);
  await owner.drain();
  let sequence = 0;
  const start = async (parameters = {}) => {
    announced = Promise.withResolvers();
    const caller = { sessionId: main.sessionId, callId: `call_agent${++sequence}` };
    const controller = new AbortController();
    const outcome = inbox.request(caller, { projectId: project.id, prompt: '/read #context', ...parameters },
      { signal: controller.signal }).then((value) => ({ value }), (error) => ({ error }));
    cleanups.push(async () => { controller.abort(); await outcome; });
    await announced.promise;
    return { outcome, caller };
  };
  return { ...f, dataDir, project, projects, settings, state, main, start, build,
    get results() {
      if (!results) throw new TypeError('The split result fixture has not been built');
      return results;
    },
    get owner() { return owner; }, get work() { return work; } };
}
