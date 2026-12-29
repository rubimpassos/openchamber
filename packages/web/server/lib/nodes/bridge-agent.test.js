import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentMachineBridge } from './bridge-agent.js';
import { MACHINE_BRIDGE_ROUTE } from './bridge-contract.js';

const INSTANCE = '6f2f0c53-7a0f-4b51-9f0e-1c7f0a5a9f10';
const NODE = '14451656462e';
const closers = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const setup = async (options = {}) => {
  const records = { revision: 'a:1', items: [] };
  const bridge = createAgentMachineBridge({
    delegations: { load: async () => undefined, adopt: async (raw) => raw !== null, all: () => records.items, revision: () => records.revision },
    isBlocked: () => false, ...options,
  });
  closers.push(bridge.close);
  const app = express();
  bridge.registerRoutes(app, express, { onConnect: () => undefined, onOutbox: () => undefined });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const http = request(server);
  const connect = (body = {}) => http.post(`${MACHINE_BRIDGE_ROUTE}/connect`).send({ instance: INSTANCE, working: [], delegations: [], ...body });
  const next = (known = 'a:1', instance = INSTANCE) => http.get(`${MACHINE_BRIDGE_ROUTE}/next`).query({ instance, known });
  const ask = () => bridge.host.request(NODE, { method: 'GET', path: '/api/openchamber/node/status', headers: {}, body: null, timeoutMs: 60_000 });
  return { bridge, records, http, connect, next, ask };
};

describe('requests an agent leaves for the front door', () => {
  it('refuses at once while no front door is connected', async () => {
    const { bridge, ask } = await setup();
    await expect(ask()).rejects.toMatchObject({ code: 'node_unreachable' });
    await expect(bridge.host.known()).resolves.toEqual([]);
    await expect(bridge.findHolder('ses_a')).resolves.toBe(null);
  });

  it('refuses a request nobody collects once the front door stays silent', async () => {
    const { connect, next, ask } = await setup({ holdMs: 1, silenceMs: 50 });
    await connect().expect(204);
    await next().expect(204);
    await expect(ask()).rejects.toMatchObject({ code: 'node_unreachable' });
  });

  it('hands a request out once and passes on the answer or the reason it failed', async () => {
    const { connect, next, ask, http } = await setup({ holdMs: 1 });
    await connect().expect(204);
    const answered = ask();
    const failed = ask();
    const failure = expect(failed).rejects.toMatchObject({ code: 'server_mismatch', message: 'Another server answered' });
    const [first, second] = [(await next().expect(200)).body.work, (await next().expect(200)).body.work];
    expect(first.request).toMatchObject({ kind: 'request', nodeId: NODE, method: 'GET' });
    await next().expect(204);
    await http.post(`${MACHINE_BRIDGE_ROUTE}/answer/${first.id}`).query({ status: 404 }).set('content-type', 'application/octet-stream').send(Buffer.from('gone')).expect(204);
    await http.post(`${MACHINE_BRIDGE_ROUTE}/failure/${second.id}`).send({ code: 'server_mismatch', message: 'Another server answered' }).expect(204);

    const { status, body } = await answered;
    expect({ status, text: Buffer.concat(await body.toArray()).toString() }).toEqual({ status: 404, text: 'gone' });
    await failure;
  });

  it('sends the records of delegated sessions only to a front door whose copy is old', async () => {
    const { connect, next, records } = await setup({ holdMs: 1 });
    records.items = [{ sessionId: 'ses_a' }];
    await connect().expect(204);
    expect((await next('').expect(200)).body).toEqual({ revision: 'a:1', delegations: [{ sessionId: 'ses_a' }], work: null });
    await next('a:1').expect(204);
    records.revision = 'a:2';
    expect((await next('a:1').expect(200)).body).toMatchObject({ revision: 'a:2', delegations: [{ sessionId: 'ses_a' }] });
  });

  it('keeps waiting for the work a front door still has after a broken poll, and gives up on the rest', async () => {
    const { connect, next, ask, http } = await setup({ holdMs: 1 });
    await connect().expect(204);
    const kept = ask();
    const dropped = expect(ask()).rejects.toMatchObject({ code: 'node_unreachable', message: expect.stringContaining('may already have been done') });
    const first = (await next().expect(200)).body.work;
    await next().expect(200);

    await connect({ working: [first.id] }).expect(204);
    await dropped;
    await next().expect(204);
    await http.post(`${MACHINE_BRIDGE_ROUTE}/answer/${first.id}`).query({ status: 200 }).send(Buffer.from('{}')).expect(204);
    await expect(kept).resolves.toMatchObject({ status: 200 });
  });

  it('gives a machine only the time the asker has left', async () => {
    let clock = 1_000;
    const { connect, next, ask, bridge } = await setup({ holdMs: 1, now: () => clock });
    await connect().expect(204);
    void ask().catch(() => undefined);
    clock += 4_000;
    expect((await next().expect(200)).body.work.request.timeoutMs).toBe(56_000);
    bridge.close();
  });

  it('does not lose a session that already runs because the front door cannot say who holds it', async () => {
    const { connect, next, bridge, http } = await setup({ holdMs: 1 });
    await connect().expect(204);
    const claimant = bridge.claimantOf('ses_new');
    const found = expect(bridge.findHolder('ses_new')).rejects.toMatchObject({ code: 'node_unreachable' });
    for (let count = 0; count < 2; count += 1) {
      const { work } = (await next().expect(200)).body;
      await http.post(`${MACHINE_BRIDGE_ROUTE}/failure/${work.id}`).send({ code: 'node_unreachable', message: 'Gone' }).expect(204);
    }
    await expect(claimant).resolves.toBe(null);
    await found;
  });

  it('refuses a front door whose records cannot be read while it has none itself', async () => {
    const { connect, next } = await setup();
    await connect({ delegations: null }).expect(409);
    await next().expect(409);
  });

  it('turns away a poll of a front door that did not connect to this process', async () => {
    const { connect, next } = await setup({ holdMs: 1 });
    await next().expect(409);
    await connect().expect(204);
    await next('', '0b1f2a64-55ef-4a55-8f0e-3a0b8a6b7c11').expect(409);
  });
});
