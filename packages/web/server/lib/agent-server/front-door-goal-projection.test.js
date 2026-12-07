import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { hostWorkQueueFixture } from '../bots/host-work-queue.test-support.js';
import { createSpacesHost } from '../spaces/host.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { createMemoryPlace } from '../spaces/places/memory-place.js';
import { SpaceError } from '../spaces/errors.js';
import { createFrontDoor, frontDoorRequestGate } from './front-door.js';

const cleanup = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
const metadata = { pins: ['calculator'], openchamber: { retained: 'child', goal: { id: 'unchecked' } } };

async function fixture() {
  const f = await hostWorkQueueFixture({ start: false });
  const applied = await f.owner.apply(f.sessionId, f.command('create', 'Verify calculator zero.'));
  const spaceId = f.state.spaces[0].id;
  createSpaceRecords({ dataDir: f.dataDir }).write(spaceId, {
    placeId: 'memory', name: 'Calculator', network: { mode: 'open' },
    repository: f.project.path, spacePath: f.directory,
  });
  const place = createMemoryPlace();
  place.list = async () => { throw new SpaceError('place_unreachable', 'Controlled unavailable place'); };
  const spaces = createSpacesHost({
    dataDir: f.dataDir, place, listProjectDirectories: async () => [f.project.path],
    logger: { warn() {}, info() {} },
  });
  cleanup.push(() => spaces.close());
  const work = { id: f.sessionId, location: { directory: f.directory }, metadata, time: { created: 1 } };
  const ordinary = { ...work, id: 'ses_ordinary' };
  spaces.index.acceptSpaceList(spaceId, [work, ordinary], { complete: true });
  const agent = { id: 'ses_agent', location: { directory: '/agent' }, metadata };
  const state = { spaces, projection: undefined, beforeRead: () => {} };
  const door = createFrontDoor({
    upstream: {
      host: 'agent.invalid', close() {},
      json: async () => {
        state.beforeRead();
        return { data: [agent, { ...work, spaceId }], cursor: { next: null } };
      },
    },
    getSpacesHost: () => state.spaces,
    getProjectSessionListGoal: () => state.projection,
    hub: {}, uiAuthController: null, isRequestOriginAllowed: () => false,
  });
  cleanup.push(() => door.close());
  const app = express();
  app.use(frontDoorRequestGate);
  app.use((req, res, next) => req.headers.authorization === 'Bearer owner' ? next() : res.sendStatus(401));
  app.use(door.middleware);
  return { ...f, applied, doorState: state, work, ordinary, agent,
    read: (route = '/api/session', headers = {}) => request(app).get(route).set({ authorization: 'Bearer owner', ...headers }) };
}

it.each(['enabled', 'off', 'revoked', 'unreadable', 'rejected'])('reads %s goals through the distinct authenticated front-door merge', async (mode) => {
  const f = await fixture();
  f.doorState.projection = mode === 'off' ? undefined : f.host.workGoalProjection.projectSessionListGoal;
  if (mode === 'revoked') await f.saveBot({ ...f.state.bot, projects: {} });
  if (mode === 'unreadable') await fs.writeFile(path.join(f.dataDir, 'bots/definitions.json'), '{');
  if (mode === 'rejected') f.doorState.projection = async () => { throw new Error('Controlled projection failure'); };

  const response = await f.read();

  expect(response.status).toBe(200);
  const expected = mode === 'enabled'
    ? { metadata: { ...metadata, openchamber: { retained: 'child', goal: f.applied.goal } }, openchamberGoalProjection: 'projected' }
    : mode === 'off' ? { metadata }
      : { metadata: { pins: ['calculator'], openchamber: { retained: 'child' } },
        openchamberGoalProjection: mode === 'revoked' ? 'revoked' : 'unavailable' };
  expect(response.body.data[0]).toEqual(f.agent);
  expect(response.body.data[1]).toEqual({ ...f.work, ...expected });
  expect(response.body.data[2]).toEqual(mode === 'rejected'
    ? { ...f.ordinary, ...expected } : f.ordinary);
  expect(response.body.cursor).toEqual({ next: null });
});

it.each([
  ['/api/session?cursor=next', {}],
  ['/api/session', { 'x-opencode-directory': '/agent' }],
  ['/api/session?location[directory]=/agent', {}],
])('keeps %s on the existing scoped-list guard', async (route, headers) => {
  const f = await fixture();
  f.doorState.projection = () => { throw new Error('Scoped lists must not project'); };

  const response = await f.read(route, headers);

  expect(response.status).toBe(200);
  expect(response.body).toEqual({ data: [f.agent], cursor: { next: null } });
});

it('resolves the current Space host and projector after the upstream read', async () => {
  const f = await fixture();
  const discarded = f.doorState.spaces;
  f.doorState.spaces = null;
  f.doorState.beforeRead = () => {
    f.doorState.spaces = discarded;
    f.doorState.projection = f.host.workGoalProjection.projectSessionListGoal;
  };

  const response = await f.read();

  expect(response.body.data[1].metadata.openchamber.goal).toEqual(f.applied.goal);
  expect(response.body.data[1].openchamberGoalProjection).toBe('projected');
});

it('keeps owner authentication ahead of goal reads', async () => {
  const f = await fixture();
  f.doorState.beforeRead = () => { throw new Error('Unauthorized reads must not reach the upstream'); };

  const response = await f.read('/api/session', { authorization: 'Bearer other' });

  expect(response.status).toBe(401);
});
