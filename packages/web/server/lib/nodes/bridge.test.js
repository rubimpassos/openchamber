import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentUpstream } from '../agent-server/agent-upstream.js';
import { createDelegations } from './delegations.js';
import { createNodeRegistry } from './registry.js';
import { createMachinesRuntime, hasMachinesForAgents, machineWork } from './wiring.js';

// The front door is another process: its own copy of the module keeps its hooks away from the agent server's.
vi.resetModules();
const frontDoor = await import('./wiring.js');

const TOKEN = 'oc_client_hub';
const PARENT = 'ses_parent';
const closers = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return server;
};
const originOf = (server) => `http://127.0.0.1:${server.address().port}`;
const temporary = async (name) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `openchamber-bridge-${name}-`));
  closers.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }));
  return directory;
};

/** A machine behind a real socket. `results` is its outbox, and `held` keeps the answer of the next session it starts. */
const machine = async () => {
  const seen = [];
  const state = { results: [], seen, held: null };
  const server = await listen((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/health') return res.end(JSON.stringify({ serverId: 'machine-1' }));
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end('{}');
      if (req.url === '/api/openchamber/node/status') return res.end(JSON.stringify({ v: 1, serverId: 'machine-1', name: 'island', version: '9.9.9', platform: 'linux', capabilities: ['node.hub.v1', 'node.agent-tools.v1'], slots: { total: 2, busy: 0, free: 2 } }));
      if (req.url === '/api/openchamber/node/outbox') return res.end(JSON.stringify({ entries: state.results, next: null }));
      if (req.url === '/api/openchamber/node/outbox/ack') {
        const { ids } = JSON.parse(body);
        state.results = state.results.filter((entry) => !ids.includes(entry.id));
        return res.end(JSON.stringify({ acknowledged: ids.length }));
      }
      if (req.method !== 'POST') return res.end(JSON.stringify({ projects: [] }));
      seen.push(JSON.parse(body));
      void Promise.resolve(state.held).then(() => res.end(JSON.stringify({ sessionId: 'ses_child', directory: '/srv/app', promptDispatched: true })));
    });
  });
  return Object.assign(state, { url: originOf(server) });
};

const resultOf = (sessionId, wake = true) => ({
  id: 'msg_0000000000000000000001', hub: 'hub', recipient: { kind: 'session', sessionId: PARENT }, sessionId,
  text: 'Done', description: 'Quick', metadata: { source: 'openchamber-session', sessionID: sessionId, state: 'completed' }, wake, at: new Date().toISOString(), acked: false,
});

const missing = async () => { throw Object.assign(new Error('not found'), { _tag: 'SessionNotFoundError' }); };
const runtimeOf = (create, options) => {
  const runtime = create({
    version: '9.9.9', saveMachineIcon: async () => undefined, readSettings: async () => ({}), readSessionStates: () => ({}),
    openCodeClient: () => ({ session: { get: missing } }), getRelayIdentity: missing, authenticateClientToken: async () => null,
    readSessionMetadata: async () => undefined, updateSessionMetadata: async () => ({ changed: false }),
    globalEventHub: { subscribeEvent: () => () => undefined, subscribeStatus: () => () => undefined, injectEvent: () => undefined },
    broadcastUiEvent: () => undefined, buildOpenCodeUrl: () => { throw new Error('no OpenCode here'); }, getOpenCodeAuthHeaders: () => ({}), ...options,
  });
  closers.push(() => runtime.close());
  return runtime;
};

/** Both servers as `runtime.ts` builds them: the front door holds the machine, the agent server has none of its own. */
const split = async ({ agents = true, recorded = [], results = [] } = {}) => {
  const island = await machine();
  island.results = results;
  const ownerDir = await temporary('owner');
  const agentDir = await temporary('agent');
  const registry = createNodeRegistry({ directory: path.join(ownerDir, 'nodes') });
  const { node } = await registry.add({ name: 'island', serverId: 'machine-1', source: 'pairing', routes: [{ kind: 'direct', url: island.url }], clientId: 'c1', token: TOKEN, last: null });
  await registry.update(node.id, (record) => ({ ...record, agents }));
  const saved = createDelegations({ directory: path.join(ownerDir, 'nodes') });
  for (const sessionId of recorded) await saved.add({ sessionId, nodeId: node.id, parentSessionId: PARENT, recipient: { kind: 'session', sessionId: PARENT } });

  const delivered = [];
  const openCode = await listen((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      delivered.push({ url: req.url, ...JSON.parse(body) });
      res.end('{}');
    });
  });
  const connected = Promise.withResolvers();
  let pollClosed = null;
  const app = express();
  app.post('/auth/session', (_req, res) => {
    res.setHeader('set-cookie', 'oc_ui_session_1=front; Path=/; Max-Age=600');
    res.end('{}');
  });
  app.use((req, res, next) => {
    if (req.headers.cookie !== 'oc_ui_session_1=front') return res.status(401).end();
    if (req.path.endsWith('/next')) {
      pollClosed = new Promise((resolve) => { res.once('close', resolve); });
      connected.resolve();
    }
    return next();
  });
  const start = () => {
    const owner = runtimeOf(frontDoor.createMachinesRuntime, { executionRole: 'owner', dataDir: ownerDir, getServerId: async () => 'hub', agentUpstream: upstream });
    return owner.start().then(() => owner);
  };
  const agentServer = await listen(app);
  const upstream = createAgentUpstream({ url: originOf(agentServer), token: 'disposable' });
  closers.push(() => upstream.close());
  const owner = await start();
  const agent = runtimeOf(createMachinesRuntime, { isAgentServer: true, dataDir: agentDir, getServerId: async () => null, buildOpenCodeUrl: (route) => `${originOf(openCode)}${route}` });
  agent.registerRoutes(app, express, { classifyRequestScope: () => 'local' }, { sessions: {}, schemaEnabled: () => false, holdAnswer: async () => undefined, poolMailbox: {} });
  await agent.start();
  await connected.promise;
  const act = (action, input = {}, contextSessionId = PARENT) => machineWork.route(action, input, null, { contextSessionId }, async () => 'here');
  const recordsOf = (directory) => fs.readFile(path.join(directory, 'nodes', 'delegations.json'), 'utf8').then((text) => JSON.parse(text).delegations, () => []);
  const stopOwner = () => {
    owner.close();
    return pollClosed;
  };
  return { island, node, stopOwner, startOwner: start, delivered, act, recordsOf, ownerDir, agentDir };
};

describe('machines for agents behind a front door', () => {
  it('starts a session on the machine and brings its result to the parent', async () => {
    const { island, node, act, delivered, recordsOf, ownerDir, agentDir } = await split({ results: [resultOf('ses_child')] });

    await expect(hasMachinesForAgents()).resolves.toBe(true);
    await expect(act('machines.list')).resolves.toMatchObject({ machines: [{ id: node.id, name: 'island', slots: { free: 2 } }] });
    const started = await act('session.create', { target: { kind: 'node', node: 'island' }, directory: `/nodes/${node.id}/srv/app`, prompt: 'Look', ownWork: true });

    expect(started).toMatchObject({ sessionId: 'ses_child', directory: `/nodes/${node.id}/srv/app`, resultDelivery: { status: 'pending' } });
    expect(island.seen).toEqual([{ action: 'session.create', input: { prompt: 'Look', directory: '/srv/app', remoteOwner: { sessionId: PARENT } } }]);

    await vi.waitFor(() => expect(island.results).toEqual([]), { timeout: 5000 });
    expect(delivered).toMatchObject([{ url: `/api/session/${PARENT}/synthetic`, id: 'msg_0000000000000000000001', resume: true }]);

    // The front door nests the session from its copy of the agent's records.
    await vi.waitFor(async () => expect(await recordsOf(ownerDir)).toEqual(await recordsOf(agentDir)), { timeout: 5000 });
    expect(await recordsOf(ownerDir)).toMatchObject([{ sessionId: 'ses_child', parentSessionId: PARENT }]);
  });

  it('takes over the records from before the split and delivers what waited for them', async () => {
    const { island, act, node, delivered, recordsOf, agentDir } = await split({ recorded: ['ses_old'], results: [resultOf('ses_old', false)] });

    await act('machines.list');
    await vi.waitFor(async () => expect(await recordsOf(agentDir)).toMatchObject([{ sessionId: 'ses_old', nodeId: node.id }]), { timeout: 5000 });
    await act('session.create', { target: { kind: 'node', node: 'island' }, directory: `/nodes/${node.id}/srv/app`, prompt: 'Look', ownWork: true });
    await vi.waitFor(() => expect(island.results).toEqual([]), { timeout: 5000 });
    expect(delivered).toMatchObject([{ url: `/api/session/${PARENT}/synthetic`, resume: false }]);
  });

  it('keeps a machine whose agents switch is off out of reach', async () => {
    const { island, act, node } = await split({ agents: false });

    await expect(act('machines.list')).resolves.toMatchObject({ machines: [] });
    await expect(hasMachinesForAgents()).resolves.toBe(false);
    await expect(act('session.create', { target: { kind: 'node', node: node.id }, directory: `/nodes/${node.id}/srv/app`, prompt: 'Look' })).rejects.toMatchObject({ statusCode: 403, code: 'agents_off' });
    expect(island.seen).toEqual([]);
  });

  it('keeps no address or token of the machine on the agent server', async () => {
    const { act, agentDir, island } = await split();
    await act('machines.list');
    const files = (await fs.readdir(agentDir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    for (const file of files) {
      const text = await fs.readFile(path.join(file.parentPath, file.name), 'utf8');
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(island.url);
    }
  });

  it('never sends a request twice when the front door restarts while a machine works on it', async () => {
    const { island, act, node, stopOwner, startOwner } = await split();
    const release = Promise.withResolvers();
    island.held = release.promise;
    const starting = expect(act('session.create', { target: { kind: 'node', node: 'island' }, directory: `/nodes/${node.id}/srv/app`, prompt: 'Look' })).rejects.toMatchObject({ statusCode: 503 });
    await vi.waitFor(() => expect(island.seen).toHaveLength(1), { timeout: 5000 });

    await stopOwner();
    await startOwner();
    await starting;
    release.resolve();

    await vi.waitFor(() => expect(hasMachinesForAgents()).resolves.toBe(true), { timeout: 5000 });
    await expect(act('machines.list')).resolves.toMatchObject({ machines: [{ id: node.id }] });
    expect(island.seen).toHaveLength(1);
  });

  it('says the machine cannot be reached once the front door is gone, and keeps local work going', async () => {
    const { act, stopOwner, node } = await split();
    await act('machines.list');
    await stopOwner();
    await expect(act('session.create', { target: { kind: 'node', node: 'island' }, directory: `/nodes/${node.id}/srv/app`, prompt: 'Look' })).rejects.toMatchObject({ statusCode: 503 });
    await expect(act('session.create', { prompt: 'Look' })).resolves.toBe('here');
    await expect(act('session.status', { sessionId: 'ses_local' })).resolves.toBe('here');
  });
});
