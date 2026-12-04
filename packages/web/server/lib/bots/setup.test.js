import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createAgentToolRuntime } from '../agent-tool/runtime.js';
import { frontDoorRequestGate } from '../agent-server/front-door.js';
import { createBotsConfig } from './config.js';
import { createBotIdentityStore } from './identities.js';
import { createBotSetupAgent } from './setup-agent.js';
import { createBotSetupOwner } from './setup-owner.js';
import { registerBotSetupOwnerRoutes } from './setup-routes.js';

const directories = [];
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});
async function fixture() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-setup-');
  directories.push(dataDir);
  const projectConfigRuntime = createProjectConfigRuntime({ fsPromises: fs, path, projectsDirPath: path.join(dataDir, 'projects') });
  const config = createBotsConfig({ projectConfigRuntime, dataDir });
  const identities = createBotIdentityStore({ dataDir });
  const identity = await identities.create({ kind: 'discord-app', label: 'Checkout bot', applicationId: '123456', botToken: 'disposable-fixture-token' });
  const state = { projects: [{ id: 'loja', path: '/repo/loja', label: 'Loja' }], session: { id: 'ses_normal' }, botSession: false, enabled: true };
  const catalog = { listProjects: async () => state.projects, listIdentities: identities.list };
  const agent = createBotSetupAgent({ ...catalog, supported: true, isEnabled: async () => state.enabled, readSession: async () => state.session, isBotSession: async () => state.botSession });
  const created = [];
  const owner = createBotSetupOwner({ ...catalog, config, readProposal: agent.read, onCreated: (id) => created.push(id) });
  const input = { name: 'Checkout investigation', mission: 'Investigate checkout failures and report findings.',
    projects: [{ projectId: 'loja', access: 'read' }], identities: [{ id: identity.id, revision: identity.revision }] };
  const prepare = () => agent.execute({ sessionId: 'ses_normal', callId: 'call_prepare', input: { action: 'setup.prepare', proposal: input } });
  const review = async () => owner.review({ ...await prepare(), sessionId: 'ses_normal', callId: 'call_prepare' });
  return { dataDir, config, projectConfigRuntime, identities, identity, state, agent, owner, input, prepare, review, created };
}

it('keeps a prepared proposal immutable without saving a bot, changing settings or scheduling work', async () => {
  const f = await fixture();
  await f.projectConfigRuntime.updateSuggestedTasksSection('loja', () => ({ enabled: true, future: 'kept' }));
  await f.config.update('loja', { concurrency: 4, retentionDays: 23 });
  const before = await fs.readFile(f.projectConfigRuntime.resolveProjectConfigPath('loja'), 'utf8');

  const prepared = await f.prepare();
  const copy = await f.agent.read(prepared.proposalId);
  copy.input.name = 'Untrusted replacement';
  const reviewed = await f.review();

  expect(reviewed.definition).toMatchObject({ name: f.input.name, mission: f.input.mission, projects: { loja: 'read' },
    identity: { discord: { identityId: f.identity.id } }, source: { kind: 'manual' }, schedule: { kind: 'manual' } });
  expect(await f.config.readDefinitions([])).toMatchObject({ revision: 0, definitions: [] });
  expect(await fs.readFile(f.projectConfigRuntime.resolveProjectConfigPath('loja'), 'utf8')).toBe(before);
  expect(JSON.stringify(reviewed)).not.toContain('disposable-fixture-token');
  expect(f.created).toEqual([]);
});

it('creates exactly one canonical definition after review and leaves other bots and project settings intact', async () => {
  const f = await fixture();
  const prior = await f.config.saveDefinitions([{ id: 'existing', name: 'Existing', mission: 'Keep this', projects: { other: 'merge' } }], 0);
  await f.config.update('loja', { concurrency: 3, retentionDays: 17 });
  const settings = await fs.readFile(f.projectConfigRuntime.resolveProjectConfigPath('loja'), 'utf8');
  const review = await f.review();

  const [first, second] = await Promise.all([f.owner.commit(review.reviewId), f.owner.commit(review.reviewId)]);

  expect(first).toEqual(second);
  const saved = await f.config.readDefinitions([]);
  expect(saved.revision).toBe(prior.revision + 1);
  expect(saved.definitions).toEqual([...prior.definitions, review.definition]);
  expect(await fs.readFile(f.projectConfigRuntime.resolveProjectConfigPath('loja'), 'utf8')).toBe(settings);
  expect(f.created).toEqual(['loja']);
});

it('refuses a stale reviewed revision without overwriting an intervening bot edit', async () => {
  const f = await fixture();
  const review = await f.review();
  const newer = await f.config.saveDefinitions([{ id: 'other', name: 'Other', mission: 'Changed elsewhere' }], 0);

  await expect(f.owner.commit(review.reviewId)).rejects.toMatchObject({ code: 'BOT_DEFINITIONS_CHANGED' });

  expect(await f.config.readDefinitions([])).toMatchObject({ revision: newer.revision, definitions: newer.definitions });
});

it('reopens the same proposal without allocating another approval while the definitions are unchanged', async () => {
  const f = await fixture();
  const first = await f.review();

  const second = await f.review();

  expect(second.reviewId).toBe(first.reviewId);
});

it('reports the saved bot when its setup card is reviewed again', async () => {
  const f = await fixture();
  const first = await f.review();
  await f.owner.commit(first.reviewId);

  expect(await f.review()).toEqual({ kind: 'created', bot: first.definition });
});

it.each(['removed', 'revision', 'kind'])('rechecks a %s identity at approval', async (change) => {
  const f = await fixture();
  const review = await f.review();
  if (change === 'removed') await f.identities.remove(f.identity.id, f.identity.revision);
  else if (change === 'revision') await f.identities.update(f.identity.id, f.identity.revision,
    { kind: 'discord-app', label: 'Replaced', applicationId: '123456', botToken: 'replacement-fixture' });
  else await f.identities.update(f.identity.id, f.identity.revision,
    { kind: 'jira-service', label: 'Different service', site: 'https://example.atlassian.net', email: 'test@example.com', apiToken: 'replacement-fixture' });

  await expect(f.owner.commit(review.reviewId)).rejects.toMatchObject({ code: 'BOT_SETUP_IDENTITY_UNAVAILABLE' });

  expect((await f.config.readDefinitions([])).definitions).toEqual([]);
});

it.each(['deleted', 'reused'])('rechecks a %s project at approval', async (change) => {
  const f = await fixture();
  const review = await f.review();
  f.state.projects = change === 'deleted' ? [] : [{ id: 'loja', path: '/different/checkout', label: 'Different' }];

  await expect(f.owner.commit(review.reviewId)).rejects.toMatchObject({ code: 'BOT_SETUP_PROJECT_UNAVAILABLE' });

  expect((await f.config.readDefinitions([])).definitions).toEqual([]);
});

it.each([
  { name: 'unknown project', patch: { projects: [{ projectId: 'missing', access: 'read' }] } },
  { name: 'unknown identity', patch: { identities: [{ id: 'missing', revision: 1 }] } },
  { name: 'stale identity', patch: { identities: [{ id: 'missing', revision: 2 }] } },
  { name: 'executable config', patch: { proof: { command: 'run', args: [] } } },
  { name: 'automatic schedule', patch: { schedule: { kind: 'daily' } } },
  { name: 'secret', patch: { token: 'untrusted-input' } },
  { name: 'approval field', patch: { approved: true } },
])('refuses $name in a proposal before it has authority', async ({ patch }) => {
  const f = await fixture();

  await expect(f.agent.execute({ sessionId: 'ses_normal', callId: 'invalid', input: { action: 'setup.prepare', proposal: { ...f.input, ...patch } } })).rejects.toThrow();

  expect((await f.config.readDefinitions([])).definitions).toEqual([]);
});

it.each([
  { id: 'ses_normal', parentID: 'ses_parent' },
  { id: 'ses_normal', metadata: { openchamber: { kind: 'workflow-agent', parentID: 'ses_parent' } } },
  { id: 'ses_normal', metadata: { openchamber: { automation: { kind: 'bot-main' } } } },
  { id: 'different_session' },
])('refuses inventory and setup from a nonordinary canonical session %#', async (session) => {
  const f = await fixture();
  f.state.session = session;

  await expect(f.agent.execute({ sessionId: 'ses_normal', callId: 'catalog', input: { action: 'setup.catalog' } })).rejects.toThrow();

  expect((await f.config.readDefinitions([])).definitions).toEqual([]);
});

it('reserves one immutable proposal for concurrent callbacks of the same session and call', async () => {
  const f = await fixture();

  const [first, repeated, changed] = await Promise.allSettled([f.prepare(), f.prepare(),
    f.agent.execute({ sessionId: 'ses_normal', callId: 'call_prepare',
      input: { action: 'setup.prepare', proposal: { ...f.input, name: 'Changed concurrently' } } })]);

  expect(first.status).toBe('fulfilled');
  expect(repeated).toEqual(first);
  expect(changed).toMatchObject({ status: 'rejected', reason: { code: 'BOT_SETUP_CALL_CHANGED' } });
});

it('refuses inventory to recorded workers even after their metadata is cleared', async () => {
  const f = await fixture();
  f.state.botSession = true;

  await expect(f.agent.execute({ sessionId: 'ses_normal', callId: 'catalog', input: { action: 'setup.catalog' } })).rejects.toMatchObject({ code: 'BOT_SETUP_ORDINARY_SESSION_REQUIRED' });
});

it('refuses ordinary Space setup before reading its identity inventory', async () => {
  const unavailable = createBotSetupAgent({ supported: false, isEnabled: async () => true, readSession: async () => { throw new Error('Unexpected session read'); },
    isBotSession: async () => false, listProjects: async () => [], listIdentities: async () => { throw new Error('Unexpected identity read'); } });

  await expect(unavailable.execute({ sessionId: 'ses_space', callId: 'catalog', input: { action: 'setup.catalog' } })).rejects.toMatchObject({ code: 'BOT_SETUP_PLACEMENT_UNSUPPORTED' });
});

it('refuses a stale setup tool after the control tool is switched off', async () => {
  const f = await fixture();
  f.state.enabled = false;

  await expect(f.agent.execute({ sessionId: 'ses_normal', callId: 'catalog', input: { action: 'setup.catalog' } })).rejects.toMatchObject({ code: 'BOT_SETUP_DISABLED' });
});

it('authenticates preparation and keeps agent calls outside the user approval route', async () => {
  const f = await fixture();
  const tool = createAgentToolRuntime({ crypto, fsPromises: fs, path, instanceDir: f.dataDir, getActivePort: () => 4200, executeBotSetupAction: f.agent.execute });
  const token = tool.createChildEnv().OPENCHAMBER_AGENT_TOOL_TOKEN;
  const app = express();
  tool.registerRoutes(app, express);
  registerBotSetupOwnerRoutes(app, { owner: f.owner, isAgentRequest: tool.authorizeRequest });
  const callback = (input, authorization = `Bearer ${token}`) => request(app).post('/api/openchamber/agent-tool').set('authorization', authorization)
    .send({ tool: 'openchamber_bot_setup', sessionID: 'ses_normal', contextSessionId: 'forged', callID: 'call_prepare', input });
  await callback({ action: 'setup.prepare', proposal: f.input }, 'Bearer incorrect').expect(401);
  const pluginDirectory = await tool.materializePlugin({ includeControl: true, includeWeb: false, includeMemory: false });
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_URL', 'http://localhost/api/openchamber/agent-tool');
  vi.stubEnv('OPENCHAMBER_AGENT_TOOL_TOKEN', token);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/mcp-tools')) return Response.json({ ok: true });
    const response = await request(app).post('/api/openchamber/agent-tool').set('authorization', init.headers.authorization).send(JSON.parse(init.body));
    return Response.json(response.body, { status: response.status });
  });
  const tools = {};
  const plugin = await import(pathToFileURL(path.join(pluginDirectory, 'index.js')).href);
  const cleanup = await plugin.default.setup({
    location: { directory: '/repo/loja' }, agent: { transform: () => {} },
    session: { hook: async () => {} },
    tool: { list: async () => [], transform: (edit) => edit({ list: () => [], add: (entry) => { tools[entry.name] = entry; }, remove: () => {}, namespace: () => {} }) },
  });
  let prepared;
  try {
    prepared = JSON.parse((await tools.openchamber_bot_setup.execute({ action: 'setup.prepare', parameters: { proposal: f.input } },
      { sessionID: 'ses_normal', id: 'call_prepare', messageID: 'msg_prepare', progress: async () => {}, signal: new AbortController().signal })).content);
  } finally { await cleanup(); }
  expect(prepared).toMatchObject({ ok: true, action: 'setup.prepare' });
  const reviewed = await request(app).post('/api/bots/setup/review')
    .send({ proposalId: prepared.data.proposalId, sessionId: 'ses_normal', callId: 'call_prepare' }).expect(200);

  expect((await callback({ action: 'setup.commit', reviewId: reviewed.body.reviewId })).body.ok).toBe(false);
  await request(app).post('/api/bots/setup/create').set('authorization', `Bearer ${token}`).send({ reviewId: reviewed.body.reviewId }).expect(403);
  await request(app).post('/api/bots/setup/create').send({ reviewId: reviewed.body.reviewId, approved: true }).expect(400);
  expect((await f.config.readDefinitions([])).definitions).toEqual([]);
  await request(app).post('/api/bots/setup/create').send({ reviewId: reviewed.body.reviewId }).expect(200);
  expect((await f.config.readDefinitions([])).definitions).toHaveLength(1);
});

it('keeps setup owner routes local behind the front door and refuses its private proposal transport', async () => {
  const f = await fixture();
  const app = express();
  app.use(frontDoorRequestGate);
  registerBotSetupOwnerRoutes(app, { owner: f.owner, isAgentRequest: () => false });
  app.use((_req, res) => res.status(418).end());
  const prepared = await f.prepare();

  await request(app).get(`/api/openchamber/bot-setup-agent/proposals/${prepared.proposalId}`).expect(403);
  const reviewed = await request(app).post('/api/bots/setup/review?directory=%2Fspaces%2Funtrusted')
    .send({ ...prepared, sessionId: 'ses_normal', callId: 'call_prepare' }).expect(200);
  await request(app).post('/api/bots/setup/create').send({ reviewId: reviewed.body.reviewId }).expect(200);

  expect((await f.config.readDefinitions([])).definitions[0].projects).toEqual({ loja: 'read' });
});
