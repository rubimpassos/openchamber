import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture, deferred } from '../bots/work-goal-lifecycle.test-support.js';
import { botInputDigest } from '../bots/effect-owner.js';
import { BotServiceError } from '../bots/services/contracts.js';
import { createSpacesHost } from './host.js';
import { createSpaceRecords } from './space-records.js';
import { createMemoryPlace } from './places/memory-place.js';
import { SpaceError } from './errors.js';

const hosts = [];
afterEach(() => { for (const host of hosts.splice(0)) host.close(); });
const childMetadata = {
  pins: ['calculator'],
  openchamber: { retained: 'child', goal: { id: 'unchecked', status: 'complete' } },
};
const row = (id, directory, extra = {}) => ({
  id, location: { directory }, title: id, time: { created: 1 }, ...extra,
});

async function catalogue(f, rows, reachable = false) {
  const spaceId = f.state.spaces[0].id;
  createSpaceRecords({ dataDir: f.dataDir }).write(spaceId, {
    placeId: 'memory', name: 'Calculator', network: { mode: 'open' },
    repository: f.project.path, spacePath: f.directory,
  });
  const place = createMemoryPlace();
  const traffic = { exec: 0, connect: 0 };
  place.list = async () => {
    if (!reachable) throw new SpaceError('place_unreachable', 'Controlled unavailable place');
    return [{ id: spaceId, name: 'Calculator', project: '', created: '', state: 'exited', orphans: [], missing: [], damaged: false }];
  };
  place.exec = async () => { traffic.exec += 1; throw new Error('No native exec'); };
  place.connect = async () => { traffic.connect += 1; throw new Error('No native connection'); };
  const host = createSpacesHost({
    dataDir: f.dataDir, place, logger: { warn: () => {}, info: () => {} },
    listProjectDirectories: async () => [f.project.path],
  });
  hosts.push(host);
  host.index.observeHostRecords([row('ses_host', '/host')]);
  host.index.acceptSpaceList(spaceId, rows, { complete: true });
  return { host, traffic, spaceId };
}

async function prepared() {
  const f = await fixture();
  const applied = await f.owner.apply(f.sessionId, f.command('create', 'Verify calculator zero.'));
  f.state.requests.length = 0;
  const access = { readBot: vi.fn(async () => f.state.bot), listProjects: vi.fn(async () => [f.project]) };
  const concurrency = { active: 0, maximum: 0 };
  const projectMetadata = vi.fn(async ({ source, metadata }) => {
    concurrency.active += 1;
    concurrency.maximum = Math.max(concurrency.maximum, concurrency.active);
    try { return await f.owner.projectChildMetadata({ source, metadata, access }); }
    finally { concurrency.active -= 1; }
  });
  return { ...f, applied, access, projectMetadata, concurrency };
}

it.each(['array', 'envelope'])('projects accepted Space goals in an %s without changing neighboring records or list coverage', async (shape) => {
  const f = await prepared();
  const ordinary = row('ses_ordinary', f.directory, {
    metadata: { openchamber: { automation: { source: 'bot' }, goal: { id: 'ordinary' } } },
    openchamberGoalProjection: 'revoked',
  });
  const work = row(f.sessionId, f.directory, {
    metadata: childMetadata, parentID: 'child-display-parent', model: { id: 'flash', providerID: 'granted' },
  });
  const empty = row('ses_empty', `${f.directory}/sub`);
  const { host, traffic, spaceId } = await catalogue(f, [
    ordinary, work, empty, row('ses_host', f.directory), row('ses_outside', '/outside'),
  ]);
  const hostRow = row('ses_host', '/host', { metadata: childMetadata });
  const payload = shape === 'array' ? [hostRow] : { data: [hostRow], cursor: { next: 'host-next' }, retained: 'envelope' };
  const before = await host.mergeSessionList(payload);
  const reads = vi.spyOn(fs, 'readFile');

  const result = await host.mergeSessionList(payload, f.projectMetadata);

  const resultRows = Array.isArray(result) ? result : result.data;
  const beforeRows = Array.isArray(before) ? before : before.data;
  expect(resultRows).toEqual([
    hostRow, beforeRows[1],
    { ...work, metadata: { ...childMetadata, openchamber: { retained: 'child', goal: f.applied.goal } }, openchamberGoalProjection: 'projected' }, empty,
  ]);
  expect(resultRows[0]).toBe(hostRow);
  expect(resultRows[1]).toBe(beforeRows[1]);
  expect(resultRows[1]).not.toHaveProperty('openchamberGoalProjection');
  if (shape === 'envelope') {
    expect(result.spaces).toEqual(before.spaces);
    expect(result.cursor).toBe(payload.cursor);
    expect(result.retained).toBe('envelope');
  }
  expect(f.projectMetadata.mock.calls.map(([input]) => input.source)).toEqual([
    { sessionId: ordinary.id, spaceId, directory: f.directory },
    { sessionId: f.sessionId, spaceId, directory: f.directory },
    { sessionId: empty.id, spaceId, directory: empty.location.directory },
  ]);
  expect(reads.mock.calls.filter(([file]) => String(file).includes('/bots/work-goal-lifecycle/') && String(file).endsWith('.json'))).toHaveLength(3);
  expect(reads.mock.calls.filter(([file]) => String(file).includes('/bots/work-sessions/') && String(file).endsWith('.json'))).toHaveLength(1);
  expect(f.access.readBot).toHaveBeenCalledTimes(1);
  expect(f.access.listProjects).toHaveBeenCalledTimes(1);
  expect(f.concurrency.maximum).toBe(1);
  expect(f.state.requests).toEqual([]);
  expect(traffic).toEqual({ exec: 0, connect: 0 });
});

it.each([
  ['revoked', 'revoked'],
  ['disabled', 'revoked'],
  ['deleted', 'revoked'],
  ['registration', 'revoked'],
  ['missing-registration', 'revoked'],
  ['duplicate-registration', 'revoked'],
  ['wrong-bot', 'unavailable'],
  ['registration-unreadable', 'unavailable'],
  ['lookup-failed', 'unavailable'],
  ['corrupt-record', 'unavailable'],
  ['wrong-directory', 'unavailable'],
  ['callback-failed', 'unavailable'],
  ['callback-threw', 'unavailable'],
])('isolates a %s projection and retains ordinary neighboring goals', async (failure, reason) => {
  const f = await prepared();
  const ordinary = row('ses_ordinary', f.directory, { metadata: childMetadata, openchamberGoalProjection: 'revoked' });
  const work = row(f.sessionId, failure === 'wrong-directory' ? `${f.directory}/other` : f.directory, { metadata: childMetadata });
  const { host } = await catalogue(f, [work, ordinary]);
  const before = await host.mergeSessionList({ data: [], cursor: {} });
  if (failure === 'revoked') {
    const allowed = await host.mergeSessionList({ data: [], cursor: {} }, f.projectMetadata);
    expect(allowed.data[0].metadata.openchamber.goal).toEqual(f.applied.goal);
    f.projectMetadata.mockClear();
  }
  switch (failure) {
    case 'revoked': f.state.bot = { ...f.state.bot, projects: {} }; break;
    case 'disabled': f.state.bot = { ...f.state.bot, enabled: false }; break;
    case 'deleted': {
      f.access.readBot.mockRejectedValue(new BotServiceError('BOT_DEFINITION_REQUIRED', 'The bot does not exist.'));
      break;
    }
    case 'registration': f.access.listProjects.mockResolvedValue([{ ...f.project, path: '/changed/project' }]); break;
    case 'missing-registration': f.access.listProjects.mockResolvedValue([]); break;
    case 'duplicate-registration': f.access.listProjects.mockResolvedValue([f.project, f.project]); break;
    case 'wrong-bot': f.state.bot = { ...f.state.bot, id: 'other' }; break;
    case 'registration-unreadable': f.access.listProjects.mockRejectedValue(new Error('Registration lookup failed')); break;
    case 'lookup-failed': f.access.readBot.mockRejectedValue(new Error('Definition lookup failed')); break;
    case 'corrupt-record':
      await fs.writeFile(path.join(f.dataDir, 'bots/work-goal-lifecycle', `${botInputDigest({ sessionId: f.sessionId })}.json`), '{');
      break;
    case 'wrong-directory': break;
    case 'callback-failed':
      f.projectMetadata.mockImplementation(async ({ source, metadata }) => {
        if (source.sessionId === f.sessionId) throw new Error('Projection failed');
        return f.owner.projectChildMetadata({ source, metadata, access: f.access });
      });
      break;
    case 'callback-threw':
      f.projectMetadata.mockImplementation(({ source, metadata }) => {
        if (source.sessionId === f.sessionId) throw new Error('Projection threw');
        return f.owner.projectChildMetadata({ source, metadata, access: f.access });
      });
      break;
    default: throw new Error(`Unexpected failure ${failure}`);
  }

  const result = await host.mergeSessionList({ data: [], cursor: {} }, f.projectMetadata);

  expect(result.data).toEqual([
    { ...work, metadata: { pins: ['calculator'], openchamber: { retained: 'child' } }, openchamberGoalProjection: reason },
    before.data[1],
  ]);
  expect(result.spaces).toEqual(before.spaces);
  expect(result.data[1]).not.toHaveProperty('openchamberGoalProjection');
  expect(f.projectMetadata).toHaveBeenCalledTimes(2);
  expect(f.state.requests).toEqual([]);
  expect(host.index.snapshot()[0].records[0].metadata).toEqual(childMetadata);
});

it('projects an archived row from a stopped Space under its current read grant', async () => {
  const f = await prepared();
  const paused = await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: f.applied.registration });
  f.state.requests.length = 0;
  const work = row(f.sessionId, f.directory, { metadata: childMetadata, time: { created: 1, archived: 2 } });
  const { host } = await catalogue(f, [work], true);

  const result = await host.mergeSessionList([row('ses_host', '/host')], f.projectMetadata);

  expect(result[1]).toEqual({ ...work, metadata: { pins: ['calculator'], openchamber: { retained: 'child', goal: paused.goal } }, openchamberGoalProjection: 'projected' });
  expect(f.state.requests).toEqual([]);
  expect(host.index.snapshot()[0].state).toBe('stale');
});

it('keeps concurrent projections out of the accepted index while a newer goal generation is committed', async () => {
  const f = await prepared();
  const work = row(f.sessionId, f.directory, { metadata: childMetadata });
  const { host } = await catalogue(f, [work]);
  const entered = deferred();
  const release = deferred();
  const earlier = host.mergeSessionList([], async (input) => {
    const result = await f.projectMetadata(input);
    entered.resolve();
    await release.promise;
    return result;
  });
  await Promise.race([entered.promise, earlier.then(() => { throw new Error('The accepted row was not projected'); })]);
  let later;
  let paused;
  try {
    paused = await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: f.applied.registration });
    later = await host.mergeSessionList([], f.projectMetadata);
  } finally { release.resolve(); }

  expect((await earlier)[0].metadata.openchamber.goal).toEqual(f.applied.goal);
  expect(later[0].metadata.openchamber.goal).toEqual(paused.goal);
  expect(host.index.snapshot()[0].records[0]).toEqual(work);
});

it('marks an accepted pending goal as projected with an explicit null payload', async () => {
  const f = await fixture();
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  const pending = f.owner.apply(f.sessionId, f.command());
  await entered.promise;
  const work = row(f.sessionId, f.directory, { metadata: childMetadata });
  const { host } = await catalogue(f, [work]);
  let result;
  try {
    result = await host.mergeSessionList([], (input) => f.owner.projectChildMetadata({
      ...input, access: { readBot: async () => f.state.bot, listProjects: async () => [f.project] },
    }));
  } finally { release.resolve(); await pending; }

  expect(result).toEqual([{ ...work, metadata: {
    pins: ['calculator'], openchamber: { retained: 'child', goal: null },
  }, openchamberGoalProjection: 'projected' }]);
});
