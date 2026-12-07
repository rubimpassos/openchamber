import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { request as httpRequest } from 'node:http';
import express from 'express';
import { fixture as executionFixture, cleanups, serve } from '../agent-server/bot-service-main.test-support.js';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { createAgentBotMainResultReceiver } from '../agent-server/bot-service-main.js';
import { createBotExecutionOwner } from './agent-execution-owner.js';
import { createBotMainExecutionHandlers } from './agent-execution-main.js';
import { createBotMainCreateInbox } from './main-create-inbox.js';
import { createOwnerBotMainSessions } from './owner-main-sessions.js';
import { createOwnerBotMainCreate } from './owner-main-create.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createSplitBotWorkCreate } from './split-work-create.js';
import { createDispatchResultsRuntime } from '../dispatch-results/runtime.js';
import { createSessionKnowledgeRuntime } from '../session-knowledge/runtime.js';
import { expandSnippets } from '../snippets/snippets.js';
import { botGit } from './production-git.js';
import { createBotChildServer } from './host-child.js';
import { BOT_WORK_SPACE_INBOX_ROUTE } from './work-space-inbox.js';

export async function fixture({ nativeCheckout = false, placementFactory = createBotWorkSpacePlacement, withWorkInbox = false } = {}) {
  const f = await executionFixture();
  if (nativeCheckout) {
    await botGit(f.project.path, ['init', '--initial-branch=main', '--quiet']);
    await botGit(f.project.path, ['config', 'user.name', 'Fixture']);
    await botGit(f.project.path, ['config', 'user.email', 'fixture@example.test']);
    await botGit(f.project.path, ['config', 'commit.gpgsign', 'false']);
    await fs.writeFile(path.join(f.project.path, 'base.txt'), 'local default\n');
    await botGit(f.project.path, ['add', '.']);
    await botGit(f.project.path, ['commit', '-m', 'Fixture base']);
    await botGit(f.project.path, ['update-ref', 'refs/remotes/origin/main', (await botGit(f.project.path, ['rev-parse', 'HEAD'])).trim()]);
    await botGit(f.project.path, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
    await botGit(f.project.path, ['switch', '-c', 'primary']);
    await fs.writeFile(path.join(f.project.path, 'base.txt'), 'primary branch\n');
    await botGit(f.project.path, ['commit', '-am', 'Fixture primary']);
    await fs.writeFile(path.join(f.project.path, 'staged.txt'), 'staged\n');
    await botGit(f.project.path, ['add', 'staged.txt']);
    await fs.writeFile(path.join(f.project.path, 'base.txt'), 'unstaged\n');
    await fs.writeFile(path.join(f.project.path, 'untracked.txt'), 'untracked\n');
  }
  const projects = [f.project];
  const state = { available: true, allocations: [], requests: [], catalog: [], prompts: [], sessions: new Map(),
    instructions: new Map(), messages: [], messagePages: new Map(), synthetics: new Map(), active: {}, violations: [], fault: null, knowledge: false,
    afterRequest: async () => {}, beforePlacement: async () => {}, onWorkPending: () => {} };
  const snippetDirectory = path.join(f.root, 'space-code');
  await fs.mkdir(path.join(snippetDirectory, '.opencode/snippet'), { recursive: true });
  await fs.writeFile(path.join(snippetDirectory, '.opencode/snippet/context.md'), 'Space context');
  const knowledge = createSessionKnowledgeRuntime({
    resolveProjectId: async () => null, projectContextRuntime: { readContext: async () => ({ notes: [], plans: [] }) },
    agentMemoryRuntime: { readAll: async () => ({ global: [], project: [] }) },
    readSessionMetadata: async (id) => state.sessions.get(id)?.metadata,
    readBotPurpose: async () => null,
    instructionEntries: {
      put: async (_id, _directory, key, text) => { state.instructions.set(key, text); },
      remove: async (_id, _directory, key) => { state.instructions.delete(key); },
    },
  });
  f.bot.isolated = true;
  f.bot.space = { grants: [{ kind: 'custom', provider: 'catalog' }] };
  const nativeClientFor = f.deps.clientFor;
  f.deps.readSettings = async () => ({ projects, defaultModel: 'catalog/chosen', defaultAgent: 'build' });
  f.deps.clientFor = (directory) => directory !== f.project.path ? nativeClientFor(directory) : createOpenCodeClient({
    baseUrl: 'http://catalog.invalid', directory,
    fetchImpl: async (url, init) => {
      const route = new URL(url).pathname;
      state.catalog.push({ route, directory: decodeURIComponent(new Headers(init.headers).get('x-opencode-directory')) });
      switch (route) {
        case '/api/model': return Response.json({ data: [{ providerID: 'catalog', id: 'chosen', modelID: 'upstream',
          variants: [{ id: 'high' }] }, { providerID: 'other', id: 'chosen', modelID: 'chosen' }] });
        case '/api/agent': return Response.json({ data: [{ id: 'build', mode: 'primary' }] });
        case '/api/config': return Response.json([]);
        default: throw new Error(`Unexpected catalog operation ${route}`);
      }
    },
  });
  await f.restart();
  const dataDir = path.join(f.root, 'owner');
  const owners = { dataDir, upstream: f.upstream, readBot: async (id) => id === f.bot.id ? f.bot : null,
    listProjects: async () => projects, select: async () => f.request.capture.selection };
  const mains = createOwnerBotMainSessions(owners);
  const main = await mains.ensure(f.bot.id);
  const execution = createBotExecutionOwner(f.deps);
  cleanups.push(async () => { await execution.gateway.stop(); await execution.artifacts.capture.flush(); });
  let announced = Promise.withResolvers();
  const inbox = createBotMainCreateInbox(execution, { onPending: (event) => announced.resolve(event) });
  const handlers = createBotMainExecutionHandlers(execution, inbox);
  f.controls.reply = (operation, input) => operation === 'session-select' || operation.startsWith('native-checkout-')
    ? f.execution.execute(operation, input) : handlers[operation](input);
  const space = { id: 'abcdef123456', directory: '/spaces/abcdef123456/project', projectDirectory: f.project.path,
    purpose: 'general', state: 'running', access: 'granted', accessFailures: [], grants: [] };
  state.spaces = [space];
  const child = withWorkInbox ? createBotChildServer({
    dataDir: path.join(f.root, 'space-child'),
    readSession: async (id) => state.sessions.get(id),
    updateMetadata: async (id, patch) => {
      const record = state.sessions.get(id);
      record.metadata = { ...record.metadata,
        openchamber: { ...record.metadata?.openchamber, ...patch.openchamber } };
      state.onWorkPending(id);
    },
  }) : null;
  const childApp = express();
  child?.registerRoutes(childApp);
  const childPeer = child ? await serve(childApp) : null;
  if (child) cleanups.push(() => child.stop());
  const host = {
    journey: {
      createBotSpace: async (input, transfer) => {
        await state.beforePlacement();
        state.allocations.push({ input, source: transfer.source, sourceDirectory: transfer.sourceDirectory });
        space.grants = input.grants;
        await transfer.onAllocated(space);
        if (state.fault === 'placement') throw new Error('Controlled partial allocation');
        return space;
      },
      listSpaces: async () => state.spaces,
    },
    manager: { verify: async () => state.violations },
    dispatcher: { requestInside: async (spaceId, input) => {
      const body = input.body ? JSON.parse(input.body.toString()) : {};
      state.requests.push({ spaceId, method: input.method, path: input.path, headers: input.headers, body });
      if (childPeer && input.path.startsWith(BOT_WORK_SPACE_INBOX_ROUTE)) {
        if (input.path.endsWith('/settle') && state.fault === 'settlement') throw new Error('Controlled lost inbox settlement');
        return new Promise((resolve, reject) => {
          const request = httpRequest(childPeer.origin + input.path, { method: input.method, headers: input.headers }, resolve);
          request.on('error', reject); request.end(input.body);
        });
      }
      const route = `${input.method} ${input.path}`;
      let status = 200;
      let result;
      const sessionId = /^\/api\/(?:experimental\/)?session\/([^/]+)/.exec(input.path)?.[1];
      const record = state.sessions.get(sessionId);
      if (route === 'POST /api/session') {
        const binding = await work.read(body.id);
        state.atCreate = binding;
        state.sessions.set(body.id, { ...body, time: { created: 1, updated: 1 } });
        if (state.fault === 'create') throw new Error('Controlled lost create response');
        const data = { ...state.sessions.get(body.id) };
        if (state.fault === 'identity') data.id = 'ses_unrelated';
        result = { data };
      } else if (route === 'POST /api/config/snippets/expand') {
        const header = input.headers['x-opencode-directory'];
        const directory = input.headers['x-opencode-directory-encoding'] === 'uri'
          ? decodeURIComponent(String(header)) : String(header);
        if (directory !== space.directory) {
          status = 400; result = { error: 'Directory not found' };
        } else result = { text: expandSnippets(body.text, snippetDirectory) };
      } else if (route === 'POST /api/session-knowledge/sync') {
        state.knowledge = true;
        result = { synced: await knowledge.sync(body.sessionId, body.directory, body.responseStyleInstruction) };
      } else if (route === 'GET /api/session/active') {
        result = { data: state.active };
      } else if (!record) {
        status = 404; result = { _tag: 'SessionNotFoundError', sessionID: sessionId, message: 'Missing in this Space' };
      } else if (input.path.endsWith('/prompt')) {
        state.prompts.push({ sessionId, ...body, record: structuredClone(record),
          instructions: [...state.instructions], knowledge: state.knowledge });
        state.active[sessionId] = { type: 'busy' };
        if (state.fault === 'prompt') throw new Error('Controlled lost prompt response');
        result = { data: state.fault === 'acknowledgement' ? {} : { id: body.id } };
      } else if (input.path.endsWith('/model')) {
        record.model = body.model; status = 204;
      } else if (input.path.endsWith('/agent')) {
        record.agent = body.agent; status = 204;
      } else if (input.path.endsWith('/synthetic') && body.metadata?.source === 'openchamber-session') {
        const key = `${sessionId}:${body.id}`;
        if (state.synthetics.has(key)) { status = 409; result = { _tag: 'ConflictError', message: 'Already delivered', resource: body.id }; }
        else { state.synthetics.set(key, { sessionId, ...body }); result = { data: { id: body.id } }; }
        if (state.fault === 'delivery') {
          await state.afterRequest(route, body);
          throw new Error('Controlled lost Space delivery');
        }
      } else if (input.path.includes('/instructions/entries/')) {
        if (state.fault === 'instructions') status = 503;
        else { state.instructions.set(input.path.split('/').at(-1), body.value); status = 204; }
      } else if (input.method === 'PATCH') {
        Object.assign(record, body); status = 204;
      } else if (input.path.endsWith('/message?limit=50&order=desc')) {
        result = { data: state.messagePages.get(sessionId) ?? state.messages, cursor: {} };
      } else {
        result = { data: record };
      }
      await state.afterRequest(route, body);
      const response = Readable.from(status === 204 ? [] : [Buffer.from(JSON.stringify(result ?? {}))]);
      response.statusCode = status; response.complete = true;
      return response;
    } },
  };
  const placementOptions = { dataDir, getSpacesHost: () => state.available ? host : null };
  if (nativeCheckout) placementOptions.nativeCheckouts = {
      create: (request) => state.nativeCheckouts.create(request),
      resolve: (request) => state.nativeCheckouts.resolve(request),
  };
  const placement = placementFactory(placementOptions);
  const workOptions = { dataDir, separated: true, spacePlacement: placement, assertStarted: () => {},
    mainFor: async (id) => await mains.botFor(id) === f.bot.id ? { botId: f.bot.id, directory: main.directory } : null,
    readBot: async () => f.bot, listProjects: async () => projects,
    resolveProject: async () => f.project,
    clientFor: () => { throw new Error('Front-door OpenCode is unavailable'); } };
  let work = createBotWorkSessions(workOptions);
  const capture = (await mains.readyCaptures())[0];
  const receiver = createAgentBotMainResultReceiver(f.upstream, {
    capture, readCapture: async () => (await mains.readyCaptures())[0],
    resolveProject: async (id) => projects.find((project) => project.id === id) ?? null, readBot: owners.readBot,
    hasSourceWork: async ({ sourceSessionId }) => {
      const binding = await work.read(sourceSessionId);
      return binding?.mainSessionId === main.sessionId && binding.botId === f.bot.id && binding.role === 'work';
    },
  });
  const results = createDispatchResultsRuntime({
    dataDir, quietMs: 1, globalEventHub: { subscribeEvent: () => () => {}, subscribeStatus: () => () => {} },
    buildOpenCodeUrl: () => { throw new Error('Collector host fallback'); }, getOpenCodeAuthHeaders: () => ({}),
    resolveSessionBackend: async (id) => {
      if (id === main.sessionId) return { id: 'agent-main', ...receiver,
        fetchActiveSessionStatuses: async () => { throw new Error('Receiver has no source reads'); },
        readSession: async () => { throw new Error('Receiver has no source reads'); },
        readMessages: async () => { throw new Error('Receiver has no source reads'); } };
      const backend = await work.dispatchBackend(id);
      if (!backend) throw new Error('Missing private work backend');
      return backend;
    },
  });
  cleanups.push(() => results.stop());
  const parameters = { projectId: f.project.id, prompt: '/review #context', model: 'catalog/upstream', agent: 'build', variant: 'high', title: 'Space work' };
  let sequence = 0;
  const start = async (changes = {}) => {
    announced = Promise.withResolvers();
    const caller = { sessionId: main.sessionId, callId: `call_split${++sequence}` };
    const controller = new AbortController();
    const waiting = inbox.request(caller, { ...parameters, ...changes }, { signal: controller.signal });
    const outcome = waiting.then((value) => ({ value }), (error) => ({ error }));
    cleanups.push(async () => { controller.abort(); await outcome; });
    await announced.promise;
    return { outcome, caller };
  };
  const build = () => {
    work = createBotWorkSessions(workOptions);
    return createOwnerBotMainCreate({ ...owners, mains,
      create: createSplitBotWorkCreate({ upstream: f.upstream, work, results,
        isSpaceSession: (id) => state.sessions.has(id) }) });
  };
  return { ...f, dataDir, projects, state, space, main, mains, inbox, results, placement, parameters, start, build,
    get work() { return work; }, workOptions, child };
}
