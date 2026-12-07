import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { hostWorkGoalFixture, hostWorkQueueFixture } from './host-work-queue.test-support.js';
import { projectSpaceSessionListGoals } from '../spaces/session-goal-projection.js';

const sourceFor = (f, sessionId = f.sessionId) => ({
  sessionId, spaceId: f.state.spaces[0].id, directory: f.directory,
});
const childMetadata = {
  pins: ['calculator'], openchamber: { retained: 'child', goal: { id: 'child', status: 'complete' } },
};

it('exposes the persisted read projector before execution readiness without reading a native runtime', async () => {
  const f = await hostWorkQueueFixture({ start: false });
  const applied = await f.owner.apply(f.sessionId, f.command('create', 'Check calculator zero.'));
  f.state.requests.length = 0;
  f.state.spaceGranted = false;
  f.state.archived = true;
  const ports = f.host.workGoalProjection;

  const result = await ports.projectSessionListGoal({ source: sourceFor(f), metadata: childMetadata });

  expect(result).toEqual({ kind: 'projected', metadata: {
    pins: ['calculator'], openchamber: { retained: 'child', goal: applied.goal },
  } });
  expect(f.state.requests).toEqual([]);
  expect(childMetadata.openchamber.goal.id).toBe('child');
});

it.each([
  ['revoked', 'revoked'],
  ['disabled', 'revoked'],
  ['deleted', 'revoked'],
  ['unreadable', 'unavailable'],
  ['scope', 'unavailable'],
])('maps %s admission through the same list and ingress ports without a child goal fallback', async (failure, marker) => {
  const f = await hostWorkGoalFixture();
  const ports = f.host.workGoalProjection;
  const source = sourceFor(f);
  if (failure === 'revoked') await f.saveBot({ ...f.state.bot, projects: {} });
  if (failure === 'disabled') await f.saveBot({ ...f.state.bot, enabled: false });
  if (failure === 'deleted') {
    const current = await f.config.readDefinitions(['project']);
    await f.config.saveDefinitions([], current.revision);
  }
  if (failure === 'unreadable') await fs.writeFile(path.join(f.dataDir, 'bots/definitions.json'), '{');
  if (failure === 'scope') source.directory = `${f.directory}/other`;
  f.state.requests.length = 0;
  const row = { id: f.sessionId, location: { directory: source.directory }, metadata: childMetadata };
  const ordinary = { ...row, id: 'ses_ordinary', openchamberGoalProjection: 'revoked' };
  const events = [];

  const lists = await projectSpaceSessionListGoals([{
    spaceId: source.spaceId, state: 'stale', records: [row, ordinary],
  }], ports.projectSessionListGoal);
  await ports.projectSessionMetadata({ source, metadata: childMetadata,
    publish: (metadata, openchamberGoalProjection) => events.push({ metadata, openchamberGoalProjection }) });

  const expected = { metadata: { pins: ['calculator'], openchamber: { retained: 'child' } }, openchamberGoalProjection: marker };
  expect(lists[0].records).toEqual([{ ...row, ...expected }, { ...row, id: 'ses_ordinary' }]);
  expect(events).toEqual([expected]);
  expect(f.state.requests).toEqual([]);
});

it('projects an auxiliary from its own durable goal while preserving ordinary and goal-free work metadata', async () => {
  const f = await hostWorkGoalFixture();
  const auxiliary = await f.auxiliary();
  const active = await f.owner.read(f.sessionId);
  const ports = f.host.workGoalProjection;
  const before = await ports.projectSessionListGoal({ source: sourceFor(f, auxiliary), metadata: childMetadata });
  const applied = await f.owner.apply(auxiliary, f.command('auxiliary', 'Check calculator subtraction.'));

  const result = await ports.projectSessionListGoal({ source: sourceFor(f, auxiliary), metadata: childMetadata });

  expect(before).toEqual({ kind: 'ordinary' });
  expect(result).toEqual({ kind: 'projected', metadata: {
    pins: ['calculator'], openchamber: { retained: 'child', goal: applied.goal },
  } });
  expect(result.metadata.openchamber.goal.id).not.toBe(active.goal.id);
});

it('keeps the private projection and its queue unmounted without the trusted hub', async () => {
  const f = await hostWorkQueueFixture({ withHub: false });
  await f.owner.apply(f.sessionId, f.command('create', 'Check calculator zero.'));

  const result = await f.request('/items', 'POST', f.input('Verify calculator addition.'));
  const ordinary = await f.request('', 'GET', undefined, { sessionId: 'ses_ordinary' });

  expect(f.host.workGoalProjection).toBeNull();
  expect(result).toMatchObject({ status: 501, body: { code: 'BOT_WORK_PLACEMENT_UNAVAILABLE' } });
  expect(ordinary).toEqual({ status: 418, body: { ordinary: true } });
  expect(f.state.prompts).toEqual([]);
});
