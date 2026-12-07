import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { OpenCode } from '@opencode/client';
import { afterEach } from 'vitest';
import { allocateBotMainSession } from '../bots/main-sessions.js';
import { createBotExecutionServices } from '../bots/agent-execution.js';
import { botDefinitionSchema } from '../bots/config.js';
import { createSessionKnowledgeRuntime } from '../session-knowledge/runtime.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createAgentUpstream, readBoundedBody } from './agent-upstream.js';
import { createAgentBotMainSessions } from './bot-service-main.js';
import { registerBotServiceRoutes } from './bot-service-routes.js';
import { BOT_SERVICE_ROUTE } from './bot-service-contract.js';

export const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
export const serve = async (app) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  cleanups.push(close);
  return { origin: `http://127.0.0.1:${server.address().port}`, close };
};
export const fixture = async ({ configureExecution = () => ({}) } = {}) => {
  const root = await fs.mkdtemp('/tmp/opencode/bot-main-service-');
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const project = { id: 'selected', path: path.join(root, 'project') };
  await fs.mkdir(project.path);
  const bot = botDefinitionSchema.parse({ id: 'bot', name: 'Bot', mission: 'Help', projects: { selected: 'read' } });
  const request = { projectId: project.id, capture: allocateBotMainSession(bot.id, {
    title: bot.name, selection: { providerID: 'test', modelID: 'model', agent: 'build', variant: 'small' },
  }, 17) };
  const sessions = new Map(); const created = []; const instructions = new Map(); const requests = [];
  const instructionTargets = new Map();
  const synthetic = new Map(); const syntheticAttempts = []; const clientDirectories = []; const syntheticPurposes = [];
  /** @type {{
   * registered: boolean, knowledge: boolean, readStatus: number | null, capture: typeof request,
   * reply: ((operation: import('./bot-service-contract.js').BotServiceOperation, input: unknown) => unknown) | null,
   * dropCreate: boolean,
   * afterExecution: ((operation: import('./bot-service-contract.js').BotServiceOperation, input: unknown, result: unknown) => Promise<void>) | null,
   * beforeRead: ((req: import('express').Request, res: import('express').Response) => Promise<void>) | null,
   * syntheticStatus: number | null, dropSynthetic: boolean
   * }} */
  const controls = { registered: true, knowledge: true, readStatus: null, capture: request, reply: null,
    dropCreate: false, afterExecution: null, beforeRead: null, syntheticStatus: null, dropSynthetic: false };
  const native = express(); native.use(express.json());
  native.post('/api/session', (req, res) => {
    created.push(req.body); sessions.set(req.body.id, req.body);
    if (controls.dropCreate) return res.destroy();
    res.json({ data: req.body });
  });
  native.get('/api/session/:id', async (req, res) => {
    await controls.beforeRead?.(req, res);
    if (res.destroyed) return;
    if (controls.readStatus) return res.status(controls.readStatus).json({ message: 'Unavailable' });
    const info = sessions.get(req.params.id);
    return info ? res.json({ data: info }) : res.status(404).json({
      _tag: 'SessionNotFoundError', sessionID: req.params.id, message: 'Session not found',
    });
  });
  native.patch('/api/session/:id', (req, res) => {
    const info = sessions.get(req.params.id);
    Object.assign(info, req.body); res.sendStatus(204);
  });
  native.post('/api/session/:id/synthetic', (req, res) => {
    syntheticPurposes.push(instructions.get('openchamber.bot-purpose'));
    syntheticAttempts.push({ sessionId: req.params.id, message: req.body });
    if (controls.syntheticStatus) return res.sendStatus(controls.syntheticStatus);
    if (!sessions.has(req.params.id)) return res.sendStatus(404);
    const key = `${req.params.id}:${req.body.id}`;
    if (synthetic.has(key)) return res.status(409).json({ _tag: 'ConflictError', message: 'Message already exists', resource: req.body.id });
    synthetic.set(key, req.body);
    if (controls.dropSynthetic) return res.destroy();
    return res.json({ data: { id: req.body.id } });
  });
  const nativePeer = await serve(native);
  const client = OpenCode.make({ baseUrl: nativePeer.origin });
  const knowledge = createSessionKnowledgeRuntime({
    projectContextRuntime: { readContext: async () => ({ notes: [], plans: [] }) },
    agentMemoryRuntime: { readAll: async () => ({ global: [], project: [] }) },
    resolveProjectId: async () => null,
    readSessionMetadata: async (id) => sessions.get(id)?.metadata,
    readBotPurpose: (id, directory) => execution.readMainPurpose(id, directory),
    instructionEntries: {
      put: async (id, directory, key, text) => {
        if (!controls.knowledge) throw new Error('Controlled instruction-store outage');
        instructions.set(key, text);
        instructionTargets.set(JSON.stringify([id, directory, key]), text);
      },
      remove: async (id, directory, key) => {
        instructions.delete(key);
        instructionTargets.delete(JSON.stringify([id, directory, key]));
      },
    },
  });
  const deps = { agentServer: true, dataDir: path.join(root, 'agent'),
    readSettings: async () => ({ projects: controls.registered ? [project] : [] }),
    clientFor: (directory) => { clientDirectories.push(directory); return client; }, sessionKnowledgeRuntime: knowledge,
    readSessionDefaults: async () => request.capture.selection,
    permissionAutoAcceptRuntime: { setSessionPolicy: async () => {} },
    activity: { fetchActiveSessionStatuses: async () => ({}), hasWorkingDescendants: async () => false, hasWorkingChildren: async () => false },
    buildOpenCodeUrl: () => { throw new Error('Unexpected fallback'); }, getOpenCodeAuthHeaders: () => ({}),
    ...configureExecution({ root, sessions }),
  };
  let execution = createBotExecutionServices(deps);
  cleanups.push(() => execution.stop());
  const password = randomUUID();
  const auth = createUiAuth({ password }); cleanups.push(() => auth.dispose());
  const agent = express();
  agent.post('/auth/session', express.json(), auth.handleSessionCreate);
  agent.use('/api', auth.requireAuth);
  registerBotServiceRoutes(agent, { services: { agentServer: true, execute: async (operation, input, options) => {
    requests.push({ operation, input: structuredClone(input) });
    const result = controls.reply ? await controls.reply(operation, input) : await execution.execute(operation, input, options);
    await controls.afterExecution?.(operation, input, result);
    return result;
  } } });
  const server = await serve(agent);
  const upstream = createAgentUpstream({ url: server.origin, token: password }); cleanups.push(() => upstream.close());
  const main = createAgentBotMainSessions(upstream, {
    readCapture: async () => controls.capture,
    resolveProject: async (id) => id === project.id ? project : null,
    readBot: async (id) => id === bot.id ? bot : null,
  });
  const send = async (operation, input = request, query = '') => {
    const body = ['main-ensure', 'main-adopt', 'main-sync'].includes(operation)
      ? { purpose: { name: bot.name, mission: bot.mission }, ...input } : input;
    const response = await upstream.request({ path: `${BOT_SERVICE_ROUTE}/${operation}${query}`, method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.statusCode, body: JSON.parse(await readBoundedBody(response, 1024 * 1024)) };
  };
  return { root, project, bot, request, sessions, created, instructions, requests, controls, main, send, server, upstream, deps,
    synthetic, syntheticAttempts, clientDirectories, instructionTargets, syntheticPurposes,
    nativeOrigin: nativePeer.origin, nativeApp: native, agentApp: agent,
    get execution() { return execution; },
    restart: async () => { await execution.stop(); execution = createBotExecutionServices(deps); } };
};
