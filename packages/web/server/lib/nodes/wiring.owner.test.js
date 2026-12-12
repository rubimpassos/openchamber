import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';

import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { machineWorkExtension } from '../machine-work/extension.js';
import { createMachineAccess } from '../machine-work/machine-access.js';
import { createMachinesRuntime } from './wiring.js';

it('serves owner status and the machine registry without a local executor or project restore', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-owner-machines-'));
  vi.stubEnv('OPENCHAMBER_ACCOUNT_API_URL', 'http://localhost:1');
  const forbidden = () => { throw new Error('The owner must not read execution state'); };
  const hub = createGlobalMessageStreamHub({
    buildOpenCodeUrl: forbidden,
    getOpenCodeAuthHeaders: forbidden,
    fetchImpl: forbidden,
  });
  const runtime = createMachinesRuntime({
    executionRole: 'owner',
    dataDir,
    version: '2.10.1',
    readSettings: forbidden,
    readSessionStates: forbidden,
    openCodeClient: forbidden,
    getServerId: async () => 'owner-machine',
    getRelayIdentity: forbidden,
    authenticateClientToken: async () => null,
    readSessionMetadata: forbidden,
    updateSessionMetadata: forbidden,
    globalEventHub: hub,
    broadcastUiEvent: () => {},
    buildOpenCodeUrl: forbidden,
    getOpenCodeAuthHeaders: forbidden,
    extend: machineWorkExtension({
      accountKeys: () => null,
      validateDirectory: forbidden,
      sessions: { openCode: forbidden, assertIdle: forbidden, prepareImportDurability: forbidden },
      registerProject: forbidden,
      accountRuntime: () => ({ lease: () => null, machines: async () => [], status: () => ({ available: false }), connectGrant: forbidden, wake: forbidden }),
      clientOfToken: async () => null,
      broadcast: () => {},
      machineAccess: createMachineAccess({ dataDir, isServer: true }),
      personDevice: false,
    }),
  });
  try {
    const app = express();
    runtime.registerRoutes(app, express, { classifyRequestScope: () => 'local' });
    await runtime.start();

    const status = await request(app).get('/api/openchamber/node/status').expect(200);
    expect(status.body).toMatchObject({
      serverId: 'owner-machine', capabilities: ['node.hub.v1', 'node.update.v1'],
      slots: { total: 0, busy: 0, free: 0 }, models: [], satellite: [],
    });
    await request(app).get('/api/openchamber/nodes').expect(200);
    expect((await request(app).get('/api/openchamber/nodes/account-machines').expect(200)).body).toEqual({ machines: [] });
    await request(app).get('/api/openchamber/node/account-consent').expect(200);
    expect((await request(app).get('/api/openchamber/node/machine-access').expect(200)).body).toEqual({ allowAccountHubs: true });
    for (const route of ['projects', 'outbox', 'satellite/projects']) {
      await request(app).get(`/api/openchamber/node/${route}`).expect(404);
    }
    await request(app).post('/api/openchamber/node/workflow-agent').send({}).expect(404);
    await request(app).post('/api/openchamber/node/projects/register').send({}).expect(404);
    await request(app).post('/api/openchamber/node/session-move/v3').send({}).expect(404);
    const files = await fs.readdir(dataDir, { recursive: true });
    expect(files.some((file) => /satellites|node-workflow|session-moves|dispatch-outbox/.test(file))).toBe(false);
  } finally {
    runtime.close();
    hub.stop();
    vi.unstubAllEnvs();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
