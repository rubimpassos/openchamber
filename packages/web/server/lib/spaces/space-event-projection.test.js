import { PassThrough } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { createSpaceEventSources } from './space-events.js';
import { createSpaceSessionIndex } from './space-sessions.js';
import { projectSpaceSessionEventGoal } from './session-goal-projection.js';
import { fixture as goalFixture } from '../bots/work-goal-lifecycle.test-support.js';

const ID = 'a1b2c3d4e5f6';
const OTHER = '0f0f0f0f0f0f';
const directory = `/spaces/${ID}/repo`;
const created = (id = 'create', extra = {}) => ({
  id, type: 'session.created', location: { directory },
  data: { sessionID: 's1', location: { directory }, title: 'Calculator',
    metadata: { other: 'retained', openchamber: { goal: { id: 'child' } } } }, ...extra,
});
const execution = (id) => ({ id, type: 'session.execution.started', data: { sessionID: 's1' } });
const write = (stream, ...events) => stream.write(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
const active = [];
afterEach(() => { for (const sources of active.splice(0)) sources.close(); });

function fixture(projectSessionMetadata) {
  const streams = new Map();
  const received = [];
  const waiters = new Map();
  const broadcasts = [];
  const queueChanged = Promise.withResolvers();
  const logs = [];
  const hub = createGlobalMessageStreamHub({
    buildOpenCodeUrl: (path) => `http://upstream.invalid${path}`,
    getOpenCodeAuthHeaders: () => ({}), deltaCoalesceWindowMs: 0,
    fetchImpl: async () => { throw new Error('host upstream is unused'); },
  });
  hub.subscribeEvent((event) => {
    received.push(event);
    waiters.get(event.payload.id ?? `${event.spaceId}:connected`)?.resolve(event);
  }, { spaces: true });
  const index = createSpaceSessionIndex({ logger: { warn: (line) => logs.push(line) } });
  const sources = createSpaceEventSources({
    index, hub, projectSessionMetadata, stallTimeoutMs: 0,
    broadcastUiEvent: (event) => {
      broadcasts.push(event);
      if (event.type === 'openchamber:message-queue.updated') queueChanged.resolve();
    },
    logger: { warn: (line) => logs.push(line) },
    requestInside: async (spaceId, request) => {
      const stream = new PassThrough();
      stream.statusCode = 200;
      const isStatus = request.path === '/api/sessions/status';
      stream.headers = { 'content-type': isStatus ? 'application/json' : 'text/event-stream' };
      if (isStatus) stream.end('{"sessions":{}}');
      else streams.set(`${spaceId}:${request.path}`, stream);
      return stream;
    },
  });
  active.push(sources);
  const next = (id) => {
    const pending = Promise.withResolvers();
    waiters.set(id, pending);
    return pending.promise;
  };
  return { sources, index, hub, streams, received, broadcasts, queueChanged, logs, next };
}

it.each([
  ['session.created', { id: 'host', status: 'paused' }],
  ['session.metadata.updated', { id: 'host', status: 'paused' }],
  ['session.created', null],
  ['session.metadata.updated', null],
])('projects %s with goal %j inside publication and keeps later native events behind it', async (type, goal) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let ownerHeld = false;
  const f = fixture(async ({ source, metadata, publish }) => {
    ownerHeld = true;
    entered.resolve({ source, metadata });
    await release.promise;
    publish({ ...metadata, openchamber: { goal } }, 'projected');
    ownerHeld = false;
  });
  const heldAtDelivery = [];
  f.hub.subscribeEvent((event) => { if (event.payload.id === 'project') heldAtDelivery.push(ownerHeld); }, { spaces: true });
  const ready = Promise.all([f.next(`${ID}:connected`), f.next(`${OTHER}:connected`)]);
  f.sources.sync([ID, OTHER]);
  await ready;
  const cursor = f.hub.cursor();
  const event = { ...created('project'), type, openchamberGoalProjection: 'revoked',
    data: { ...created().data, openchamberGoalProjection: 'unavailable' } };
  const following = f.next('following');
  write(f.streams.get(`${ID}:/api/event`), event, execution('following'));
  expect(await entered.promise).toEqual({ source: { sessionId: 's1', spaceId: ID, directory }, metadata: event.data.metadata });

  const independent = f.next('independent');
  write(f.streams.get(`${OTHER}:/api/event`), { id: 'independent', type: 'server.connected', data: {} });
  await independent;
  const queueStream = f.streams.get(`${ID}:/api/openchamber/events`);
  write(queueStream, { type: 'openchamber:message-queue.updated',
    properties: { revision: 1, session: { sessionId: 's1', directory, items: [], sendingId: null } } });
  await f.queueChanged.promise;
  const replay = () => f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame));
  expect(replay().map((entry) => entry.payload.id)).toEqual(['independent']);
  release.resolve();
  await following;

  const projected = f.received.find((entry) => entry.payload.id === 'project');
  expect(projected.payload).not.toHaveProperty('openchamberGoalProjection');
  expect(projected).toMatchObject({ origin: 'space', spaceId: ID, directory,
    payload: { data: { ...event.data, openchamberGoalProjection: 'projected',
      metadata: { other: 'retained', openchamber: { goal } } } } });
  expect(heldAtDelivery).toEqual([true]);
  expect(replay().map((entry) => entry.payload.id)).toEqual(['independent', 'project', 'following']);
  expect(projected.translated()[0].properties.info.metadata.openchamber.goal).toEqual(goal);
  expect(f.broadcasts.at(-1).properties.session).toMatchObject({ sessionId: 's1', items: [] });
}, 2_000);

it('projects only accepted native events and never forwards refused metadata as ordinary', async () => {
  const candidates = [];
  const f = fixture(({ source, metadata }) => { candidates.push({ source, metadata }); });
  f.index.observeHostRecords([{ id: 'host' }]);
  f.index.acceptSpaceList(OTHER, [{ id: 'claimed', location: { directory: `/spaces/${OTHER}/repo` } }], { complete: true });
  const ready = f.next(`${ID}:connected`);
  f.sources.sync([ID]);
  await ready;
  const cursor = f.hub.cursor();
  const done = f.next('done');
  write(f.streams.get(`${ID}:/api/event`),
    created('outside', { location: { directory: '/host/project' } }),
    created('host', { data: { ...created().data, sessionID: 'host' } }),
    created('claimed', { data: { ...created().data, sessionID: 'claimed' } }),
    created('refused'),
    { ...created('metadata'), type: 'session.metadata.updated' },
    { id: 'custom', type: 'openchamber:session-metadata', properties: { sessionID: 's1', metadata: created().data.metadata } },
    execution('done'));
  await done;
  expect(candidates).toEqual([0, 1].map(() => ({
    source: { sessionId: 's1', spaceId: ID, directory }, metadata: created().data.metadata,
  })));
  expect(f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame).payload.id)).toEqual(['custom', 'done']);
}, 2_000);

it.each(['ordinary', 'refused'])('makes publication single-use and expires the completed %s callback', async (kind) => {
  let retained;
  const f = fixture(({ metadata, publish }) => {
    retained = publish;
    if (kind === 'ordinary') {
      publish(metadata);
      publish({ openchamber: { goal: { id: 'duplicate' } } });
    }
  });
  const ready = f.next(`${ID}:connected`);
  f.sources.sync([ID]);
  await ready;
  const cursor = f.hub.cursor();
  const done = f.next('done');
  const original = created('ordinary');
  write(f.streams.get(`${ID}:/api/event`), { ...original, openchamberGoalProjection: 'projected',
    data: { ...original.data, openchamberGoalProjection: 'revoked' } }, execution('done'));
  await done;
  retained({ openchamber: { goal: { id: 'late' } } });
  expect(f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame).payload))
    .toEqual(kind === 'ordinary' ? [created('ordinary'), execution('done')] : [execution('done')]);
}, 2_000);

it('expires a synchronous projector before its queued microtask can publish', async () => {
  const f = fixture(({ metadata, publish }) => { queueMicrotask(() => publish(metadata)); });
  const ready = f.next(`${ID}:connected`);
  f.sources.sync([ID]);
  await ready;
  const cursor = f.hub.cursor();
  const done = f.next('done');
  write(f.streams.get(`${ID}:/api/event`), created('late'), execution('done'));
  await done;
  expect(f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame).payload.id)).toEqual(['done']);
}, 2_000);

it.each(['close', 'replacement'])('refuses late and retained publication after source %s', async (action) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const completed = Promise.withResolvers();
  let savedPublish;
  const f = fixture(async ({ publish }) => {
    savedPublish = publish;
    entered.resolve();
    await release.promise;
    publish({ openchamber: { goal: { id: 'late' } } });
    completed.resolve();
  });
  const ready = f.next(`${ID}:connected`);
  f.sources.sync([ID]);
  await ready;
  const cursor = f.hub.cursor();
  write(f.streams.get(`${ID}:/api/event`), created('late'), execution('old-following'));
  await entered.promise;
  f.sources.close();
  if (action === 'replacement') {
    const replacement = f.next(`${ID}:connected`);
    f.sources.sync([ID]);
    await replacement;
    const done = f.next('new-following');
    write(f.streams.get(`${ID}:/api/event`), execution('new-following'));
    await done;
  }
  release.resolve();
  await completed.promise;
  savedPublish({ openchamber: { goal: { id: 'retained' } } });
  const ids = f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame).payload.id).filter(Boolean);
  expect(ids).toEqual(action === 'replacement' ? ['new-following'] : []);
}, 2_000);

it.each(['projected', 'revoked', 'unavailable', 'thrown', 'rejected'])('publishes %s goal provenance without losing ordinary metadata or subsequent events', async (kind) => {
  const goal = await goalFixture();
  const applied = await goal.owner.apply(goal.sessionId, goal.command('create', 'Verify calculator zero.'));
  const spaceId = goal.state.spaces[0].id;
  const access = { readBot: async () => goal.state.bot, listProjects: async () => [goal.project] };
  if (kind === 'revoked') goal.state.bot = { ...goal.state.bot, projects: {} };
  if (kind === 'unavailable') access.readBot = async () => { throw new Error('Controlled unavailable definition'); };
  const f = fixture((input) => {
    if (kind === 'thrown' && input.source.sessionId === goal.sessionId) throw new Error('Controlled projector failure');
    if (kind === 'rejected' && input.source.sessionId === goal.sessionId) return Promise.reject(new Error('Controlled projector rejection'));
    return projectSpaceSessionEventGoal(input, (candidate) => goal.owner.projectChildMetadata({ ...candidate, access }));
  });
  const ready = f.next(`${spaceId}:connected`);
  f.sources.sync([spaceId]);
  await ready;
  const cursor = f.hub.cursor();
  const child = created('private', { location: { directory: goal.directory },
    data: { ...created().data, sessionID: goal.sessionId, location: { directory: goal.directory }, openchamberGoalProjection: 'projected' } });
  const ordinary = { ...child, id: 'ordinary', type: 'session.metadata.updated',
    data: { ...child.data, sessionID: 'ordinary', openchamberGoalProjection: 'revoked' } };
  const done = f.next('done');
  write(f.streams.get(`${spaceId}:/api/event`), child, ordinary, execution('done'));
  await done;

  const replay = f.hub.replayAfter(cursor).map((entry) => JSON.parse(entry.serializedFrame).payload);
  expect(replay.map((event) => event.id)).toEqual(['private', 'ordinary', 'done']);
  expect(replay[0].data.openchamberGoalProjection).toBe(kind === 'thrown' || kind === 'rejected' ? 'unavailable' : kind);
  expect(replay[0].data.metadata).toEqual({ other: 'retained',
    openchamber: kind === 'projected' ? { goal: applied.goal } : {} });
  expect(replay[1].data).toEqual({ sessionID: 'ordinary', location: { directory: goal.directory }, title: 'Calculator', metadata: created().data.metadata });
}, 3_000);
