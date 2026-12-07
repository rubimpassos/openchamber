import fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { goalEventFixture, metadataEvent } from './host-work-goal-events.test-support.js';

const metadataFrames = (socket) => socket.sent.filter((frame) => frame.payload?.type === 'session.metadata.updated');
const pausedFrame = (frame) => frame.payload?.type === 'session.metadata.updated'
  && frame.payload.data.metadata.openchamber?.goal?.status === 'paused';
const childMetadata = { pins: ['calculator'], openchamber: { retained: 'child', goal: { id: 'unchecked' } } };
const pause = (f) => f.api(`/api/openchamber/sessions/${f.sessionId}/metadata`, 'POST', {
  patch: { openchamber: { goal: { status: 'paused', statusReason: '', blockedStreak: 0 } } },
});

it('orders accepted metadata and a host Pause identically for WebSocket, SSE fallback and cursor replay', async () => {
  const f = await goalEventFixture();
  const socket = await f.socket();
  const cursor = socket.sent[0].cursor;
  const sse = await f.sse();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const read = fs.readFile;
  let holding = true;
  vi.spyOn(fs, 'readFile').mockImplementation(async (file, ...args) => {
    const value = await read(file, ...args);
    if (holding && String(file).includes('/bots/work-goal-lifecycle/') && String(file).endsWith('.json')) {
      holding = false;
      entered.resolve();
      await release.promise;
    }
    return value;
  });
  f.state.sessions.get(f.sessionId).metadata = childMetadata;
  f.writeChild(metadataEvent(f, 'before-pause', childMetadata));
  await entered.promise;
  const pausing = pause(f);
  try { expect(metadataFrames(socket)).toEqual([]); }
  finally { release.resolve(); }
  expect((await pausing).status).toBe(200);
  await socket.until(pausedFrame);
  const following = f.event(({ payload }) => payload.id === 'ordinary');
  f.writeChild(metadataEvent(f, 'after-pause', childMetadata),
    metadataEvent({ sessionId: 'ses_ordinary', directory: f.directory }, 'ordinary', childMetadata));
  await following;
  const live = metadataFrames(socket);
  const fallback = [];
  for (let index = 0; index < 4; index++) fallback.push(await sse.next());
  const reconnect = await f.socket(cursor);

  expect(live.map((frame) => frame.payload.data.metadata.openchamber.goal.status)).toEqual(['active', 'paused', 'paused', undefined]);
  expect(live.slice(0, 3).map((frame) => frame.payload.data.openchamberGoalProjection)).toEqual(['projected', 'projected', 'projected']);
  expect(live.map((frame) => ({ directory: frame.directory, spaceId: frame.spaceId, origin: frame.origin })))
    .toEqual(Array.from({ length: 4 }, () => ({ directory: f.directory, spaceId: f.state.spaces[0].id, origin: 'space' })));
  expect(live.map((frame) => frame.payload.data.metadata.pins)).toEqual(Array.from({ length: 4 }, () => ['calculator']));
  expect(fallback).toEqual(live.map((frame) => frame.payload));
  expect(reconnect.sent[0]).toEqual({ type: 'ready', scope: 'global', replayed: true });
  expect(metadataFrames(reconnect)).toEqual(live);
  expect(live[3].payload.data).toEqual({ sessionID: 'ses_ordinary', metadata: childMetadata });
  expect(live.map((frame) => frame.payload.openchamberGoalProjection)).toEqual([undefined, undefined, undefined, undefined]);
  expect([...f.streams.keys()]).toEqual(['/api/event']);
  expect(f.broadcasts.filter((event) => event.type === 'openchamber:session-metadata')).toEqual([]);
}, 10_000);

it('carries revocation through the same native stream while transient reads and SSE reconnect remain distinct', async () => {
  const f = await goalEventFixture();
  const socket = await f.socket();
  const sse = await f.sse();
  await f.saveBot({ ...f.state.bot, projects: {} });
  const revoked = f.event(({ payload }) => payload.id === 'revoked');
  f.writeChild(metadataEvent(f, 'revoked', childMetadata));
  await revoked;
  expect((await sse.next()).data).toEqual({ sessionID: f.sessionId,
    metadata: { pins: ['calculator'], openchamber: { retained: 'child' } }, openchamberGoalProjection: 'revoked' });
  sse.close();
  await f.saveBot({ ...f.state.bot, projects: { project: 'read' } });
  const definitionFile = `${f.dataDir}/bots/definitions.json`;
  const valid = await fs.readFile(definitionFile, 'utf8');
  await fs.writeFile(definitionFile, '{');
  const reconnected = await f.sse();
  const unavailable = f.event(({ payload }) => payload.id === 'unavailable');
  f.writeChild(metadataEvent(f, 'unavailable', childMetadata));
  await unavailable;
  const transient = await reconnected.next();
  await fs.writeFile(definitionFile, valid);
  const recovered = f.event(({ payload }) => payload.id === 'recovered');
  f.writeChild(metadataEvent(f, 'recovered', childMetadata));
  await recovered;
  const fresh = await reconnected.next();

  expect(transient.data.openchamberGoalProjection).toBe('unavailable');
  expect(transient.data.metadata.openchamber).toEqual({ retained: 'child' });
  expect(fresh.data.openchamberGoalProjection).toBe('projected');
  expect(fresh.data.metadata.openchamber.goal.status).toBe('active');
  expect(metadataFrames(socket).map((frame) => frame.payload.data.openchamberGoalProjection)).toEqual(['revoked', 'unavailable', 'projected']);
  expect(metadataFrames(socket).slice(1).map((frame) => frame.payload)).toEqual([transient, fresh]);
}, 10_000);
