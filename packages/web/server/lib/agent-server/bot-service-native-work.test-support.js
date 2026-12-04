import fs from 'node:fs/promises';
import path from 'node:path';
import { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import { fixture } from './bot-service-main.test-support.js';
import { createAgentBotNativeWork } from './bot-service-native-work.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

export async function nativeWorkFixture() {
  let origin;
  let settings;
  const f = await fixture({ configureExecution: () => ({
    clientFor: (directory) => createOpenCodeClient({ baseUrl: origin, directory }),
    readSettings: async () => settings,
  }) });
  origin = f.nativeOrigin;
  const project = { id: 'work', path: path.join(f.root, 'work') };
  await fs.mkdir(project.path);
  settings = { projects: [f.project, project], defaultModel: 'test/model', defaultAgent: 'build' };
  const input = {
    request: { main: f.request, sessionId: f.request.capture.session.sessionId, callId: 'create-work',
      parameters: { projectId: project.id, prompt: '/read the project', title: 'Read work' } },
    owner: { kind: 'native-session', botId: f.bot.id, sessionId: 'ses_nativework1234' },
  };
  const state = {
    bot: { ...f.bot, projects: { selected: 'read', work: 'read' } }, main: f.request, project,
    work: { sessionId: input.owner.sessionId, directory: project.path, projectId: project.id, botId: f.bot.id,
      mainSessionId: input.request.sessionId, parentSessionId: input.request.sessionId, role: 'work' },
    spaces: new Set(), afterModel: null, dropPrompt: false, acknowledge: true, prompts: [], reads: [],
  };
  const directory = (req) => decodeURIComponent(req.get('x-opencode-directory') ?? '');
  f.nativeApp.get('/api/model', (req, res) => {
    state.reads.push({ path: req.path, directory: directory(req) });
    res.json({ data: [{ providerID: 'test', id: 'model', modelID: 'upstream-model', variants: [{ id: 'small' }] }] });
  });
  f.nativeApp.get('/api/agent', (req, res) => {
    state.reads.push({ path: req.path, directory: directory(req) });
    res.json({ data: [{ id: 'build', mode: 'primary' }] });
  });
  f.nativeApp.get('/api/config', (_req, res) => res.json({ data: [] }));
  f.nativeApp.all('/api/session/:id/model', async (req, res) => {
    f.sessions.get(req.params.id).model = req.body.model;
    await state.afterModel?.();
    res.sendStatus(204);
  });
  f.nativeApp.all('/api/session/:id/agent', (req, res) => {
    f.sessions.get(req.params.id).agent = req.body.agent;
    res.sendStatus(204);
  });
  f.nativeApp.post('/api/session/:id/prompt', (req, res) => {
    state.prompts.push({ sessionId: req.params.id, ...req.body, directory: directory(req),
      permissions: structuredClone(f.sessions.get(req.params.id).permissions) });
    if (state.dropPrompt) return res.destroy();
    return res.json({ data: state.acknowledge ? { id: req.body.id } : {} });
  });
  const admission = {
    isSpaceSession: (id) => state.spaces.has(id),
    withCurrent: async (_input, operation) => operation(state),
  };
  await f.main.ensure(f.bot.id);
  const wireFor = (input) => ({
    projectRegistration: digestMutationInput({ id: project.id, path: state.project.path }), ...input,
  });
  return { ...f, input, state, settings, project, admission,
    wireFor, send: (operation, input, query) => f.send(operation, operation === 'native-work-create' ? wireFor(input) : input, query),
    work: createAgentBotNativeWork(f.upstream, admission),
    workCreated: () => f.created.filter((entry) => entry.id !== input.request.sessionId) };
}
