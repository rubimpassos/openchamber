import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { afterEach, vi } from 'vitest';
import { botDefinitionSchema } from './config.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import { registerSessionGoalRoutes } from '../session-goal/routes.js';

const roots = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});
export const deferred = () => Promise.withResolvers();
export function failWrite(area, accept) {
  const rename = fs.rename;
  let armed = true;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (armed && to.includes(`/bots/${area}/`)) {
      const record = JSON.parse(await fs.readFile(from, 'utf8'));
      if (accept(record)) {
        armed = false;
        throw new Error('Controlled state write failed');
      }
    }
    return rename(from, to);
  });
}
export async function fixture(createLifecycle = createBotWorkGoalLifecycle) {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-goal-lifecycle-');
  roots.push(dataDir);
  const objectiveDir = path.join(dataDir, 'captured-space');
  vi.stubEnv('OPENCHAMBER_DATA_DIR', objectiveDir);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Host fetch must not run'); }));
  const spaceId = 'abcdef123456';
  const directory = `/spaces/${spaceId}/workspace`;
  const project = { id: 'project', path: '/fixture/project' };
  const state = {
    bot: botDefinitionSchema.parse({
      id: 'bot', name: 'Calculator', mission: 'Finish the calculator.', isolated: true, projects: { project: 'read' },
      space: { grants: [{ kind: 'login', provider: 'granted' }] },
    }),
    modelEnabled: true, spaceGranted: true, archived: false,
    settings: {}, answer: 'The calculator and its tests work.', generations: [], objectives: [], requests: [],
    beforeGeneration: async () => {}, beforeObjective: async () => {}, objectiveFailure: false,
    beforeActivity: async () => {}, beforeMessages: async () => {}, beforeSessionRead: async () => {},
    beforeModelRead: async () => {}, beforePrompt: async () => {}, promptReply: null,
    beforePlacementCheck: async () => {},
    respond: async () => null,
    prompts: [],
    active: {}, jobs: [], messages: new Map(), activityFailure: false,
    sessions: new Map(), spaces: [],
  };
  const objectives = express();
  objectives.use(express.json());
  registerSessionGoalRoutes(objectives);
  const respond = async (input) => {
    const url = new URL(input.path, 'http://space.invalid');
    const body = input.body?.length ? JSON.parse(input.body.toString()) : null;
    state.requests.push({ route: url.pathname, method: input.method, body });
    const intercepted = await state.respond({ route: url.pathname, method: input.method, body, headers: input.headers, query: url.searchParams });
    if (intercepted) return intercepted;
    const messageSession = /^\/api\/session\/([^/]+)\/message$/.exec(url.pathname)?.[1];
    const promptSession = /^\/api\/session\/([^/]+)\/prompt$/.exec(url.pathname)?.[1];
    if (promptSession && input.method === 'POST') {
      const message = { id: body.id, sessionID: promptSession, type: 'user', time: { created: Date.now() },
        text: body.text, payload: { text: body.text }, delivery: 'queue' };
      state.prompts.push({ ...body, sessionID: promptSession, directory: input.headers['x-opencode-directory'] });
      state.messages.set(promptSession, [...(state.messages.get(promptSession) ?? []), message]);
      await state.beforePrompt();
      return { status: 200, body: { data: state.promptReply ?? message } };
    }
    if (messageSession) {
      await state.beforeMessages();
      return { status: 200, body: { data: [...(state.messages.get(messageSession) ?? [])].reverse(), cursor: null } };
    }
    if (url.pathname.startsWith('/api/goals/objective/')) {
      const key = url.pathname.split('/').at(-1);
      if (input.method === 'PUT') {
        await state.beforeObjective(key);
        if (state.objectiveFailure) return { status: 503, body: { error: 'Storage unavailable' } };
        state.objectives.push({ key, content: body.content });
      }
      const pending = request(objectives)[input.method.toLowerCase()](url.pathname);
      const response = await (body ? pending.send(body) : pending);
      return { status: response.status, body: response.body };
    }
    let data;
    switch (url.pathname) {
      case '/api/config/settings': return { status: 200, body: state.settings };
      case '/api/session/active':
        await state.beforeActivity();
        return state.activityFailure ? { status: 503, body: { error: 'Activity unavailable' } } : { status: 200, body: { data: state.active } };
      case '/api/experimental/job': data = state.jobs; break;
      case '/api/shell': data = []; break;
      case '/api/model':
        await state.beforeModelRead();
        data = [{
        id: 'flash', modelID: 'flash', providerID: 'granted', enabled: state.modelEnabled,
        limit: { context: 64_000, output: 4_000 },
      }]; break;
      case '/api/agent/title': data = { model: null }; break;
      case '/api/model/default': data = { id: 'flash', providerID: 'granted' }; break;
      case '/api/experimental/generate/text':
        state.generations.push({ ...body, directory: input.headers['x-opencode-directory'] });
        await state.beforeGeneration();
        data = { text: state.answer };
        break;
      default: {
        const id = /^\/api\/session\/([^/]+)$/.exec(url.pathname)?.[1];
        const session = state.sessions.get(id);
        if (!session) throw new Error(`Unexpected captured route ${url.pathname}`);
        if (input.method === 'GET') await state.beforeSessionRead(id);
        if (input.method === 'PATCH') {
          Object.assign(session, body);
          return { status: 204 };
        }
        const time = { ...session.time };
        if (state.archived) time.archived = 1;
        data = { ...session, time };
      }
    }
    return { status: 200, body: { data } };
  };
  const host = {
    journey: {
      createBotSpace: async (_input, { onAllocated }) => {
        const space = { id: spaceId, directory, projectDirectory: project.path, purpose: 'general',
          state: 'running', access: 'granted', accessFailures: [], grants: [{ provider: 'granted' }] };
        state.spaces.push(space);
        await onAllocated(space);
        return space;
      },
      listSpaces: async () => state.spaces.map((space) => ({ ...space, access: state.spaceGranted ? 'granted' : 'needs_access' })),
    },
    manager: { verify: async () => { await state.beforePlacementCheck(); return []; } },
    dispatcher: { requestInside: async (_id, input) => {
      input.signal?.throwIfAborted();
      input.beforeDispatch?.();
      const response = await respond(input);
      return Object.assign(Readable.from(response.body === undefined ? [] : [Buffer.from(JSON.stringify(response.body))]), {
        statusCode: response.status, complete: true,
      });
    } },
  };
  const placement = createBotWorkSpacePlacement({ dataDir, getSpacesHost: () => host });
  const workOptions = {
    dataDir, separated: false, spacePlacement: placement, assertStarted: () => {},
    mainFor: async (id) => id === 'ses_main' ? { botId: 'bot', directory: '/fixture/main' } : null,
    readBot: async () => state.bot, resolveProject: async () => project, listProjects: async () => [project],
    clientFor: () => { throw new Error('Host client must not run'); },
  };
  const work = createBotWorkSessions(workOptions);
  const admission = await work.admit({ action: 'session.create', callerSessionId: 'ses_main', contextSessionId: 'ses_main',
    input: { projectId: project.id, prompt: 'Finish the calculator.' } });
  const created = await admission.creation.place({ directory: project.path, selection: { model: { providerID: 'granted', modelID: 'flash' } } });
  const sessionId = admission.creation.allocation.sessionId;
  await admission.creation.allocation.beforeCreate(created.directory);
  state.sessions.set(sessionId, { id: sessionId, location: { directory }, model: { id: 'flash', providerID: 'granted' },
    metadata: { openchamber: { retained: 'unchanged' } }, time: { created: 1 } });
  const reopen = () => createLifecycle({ dataDir, work: createBotWorkSessions(workOptions) });
  const owner = createLifecycle({ dataDir, work });
  const command = (changeId = 'create', objective = 'Finish the calculator. '.repeat(300)) => ({
    action: 'create', changeId, expected: null, preparation: { objective, modelID: 'flash', tokenBudget: 123 },
  });
  const objectiveFile = (key) => path.join(objectiveDir, 'goals', `${key}.md`);
  return { dataDir, sessionId, directory, project, spacesHost: host, state, work, owner, reopen, command, objectiveFile };
}
