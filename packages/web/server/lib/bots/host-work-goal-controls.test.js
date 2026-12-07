import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { hostWorkGoalFixture as goalFixture } from './host-work-queue.test-support.js';
import { nextHubEvent } from './host-work-goal-events.test-support.js';
import { botInputDigest } from './effect-owner.js';
import { writeObjective } from '../session-goal/objectives.js';

const route = (f, suffix = '') => `/api/openchamber/sessions/${f.sessionId}/metadata${suffix}`;
const patch = (status) => {
  const goal = { status, statusReason: status === 'active' ? 'resumed' : '', blockedStreak: 0 };
  if (status === 'active') goal.turnsUsed = 0;
  goal.updatedAt = Date.now();
  return { patch: { openchamber: { goal } } };
};
const recordFile = (f) => path.join(f.dataDir, 'bots/work-goal-lifecycle',
  `${botInputDigest({ sessionId: f.sessionId })}.json`);

it('projects authoritative goal and stored objective through the renderer session and objective reads', async () => {
  const f = await goalFixture();
  const child = f.state.sessions.get(f.sessionId);
  child.openchamberGoalProjection = 'revoked';
  child.metadata.other = { pinned: 'keep' };
  const active = await f.owner.read(f.sessionId);
  await writeObjective(f.sessionId, 'The unrelated canonical objective.');

  const session = await f.api(`/api/session/${f.sessionId}`);
  const objective = await f.api(`/api/goals/objective/${f.sessionId}`, 'GET', undefined, { directory: null });
  const metadata = await f.api(route(f));
  const list = await f.api('/api/session?limit=100');

  expect(session.status).toBe(200);
  expect(session.body.data.openchamberGoalProjection).toBe('projected');
  expect(metadata.body.openchamberGoalProjection).toBe('projected');
  expect(list.body.data[0].openchamberGoalProjection).toBe('projected');
  expect(session.body.data.metadata).toEqual({
    other: { pinned: 'keep' }, openchamber: { retained: 'unchanged', goal: active.goal },
  });
  expect(metadata.body.metadata).toEqual(session.body.data.metadata);
  expect(list.body.data[0].metadata).toEqual(session.body.data.metadata);
  expect(objective).toEqual({ status: 200, body: { content: 'Verify calculator addition with zero.' } });
  expect(child.metadata.openchamber.goal).toBeUndefined();
  const published = nextHubEvent(f.events, ({ payload }) => payload.type === 'session.metadata.updated'
    && payload.data.metadata.openchamber.goal.status === 'paused');
  await f.api(route(f), 'POST', patch('paused'));
  expect((await published).payload.data).toMatchObject({ openchamberGoalProjection: 'projected', metadata: {
    other: { pinned: 'keep' }, openchamber: { retained: 'unchanged', goal: { status: 'paused' } },
  } });
});

it.each([200, 503])('direct Stop persists Pause before interrupt and retains it after child status %i', async (status) => {
  const f = await goalFixture();
  let atInterrupt;
  f.controls.interruptStatus = status;
  f.controls.beforeInterrupt = async () => {
    atInterrupt = JSON.parse(await fs.readFile(recordFile(f), 'utf8'));
  };

  const stopped = await f.api(`/api/session/${f.sessionId}/interrupt`, 'POST');

  expect(stopped.status).toBe(status === 200 ? 200 : 500);
  expect(f.interrupts).toHaveLength(1);
  expect(atInterrupt.changes.at(-1)).toMatchObject({ phase: 'applied', goal: { status: 'paused' } });
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('paused');
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber.goal).toBeUndefined();
});

it('a failed Pause commit prevents a direct Stop from interrupting or selecting the child goal owner', async () => {
  const f = await goalFixture();
  let failed = false;
  f.controls.beforeGoalWrite = async (record) => {
    if (!failed && record.changes.at(-1).action === 'pause') {
      failed = true;
      throw new Error('Controlled Pause commit failure');
    }
  };

  const stopped = await f.api(`/api/session/${f.sessionId}/interrupt`, 'POST');

  expect(stopped.status).toBe(500);
  expect(f.interrupts).toEqual([]);
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('active');
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber).toEqual({ retained: 'unchanged' });
});

it('shutdown clips a captured Stop waiting for native transport before it can dispatch', async () => {
  const f = await goalFixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.controls.beforeControlDispatch = async (input) => {
    entered.resolve(input.signal);
    await release.promise;
  };
  const request = f.api(`/api/session/${f.sessionId}/interrupt`, 'POST');
  const signal = await entered.promise;

  const stopping = f.host.stop();
  expect(signal.aborted).toBe(true);
  release.resolve();
  const refused = await request;
  await stopping;

  expect(refused.status).toBe(500);
  expect(f.interrupts).toEqual([]);
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('paused');
});

it('native retry keeps resume in the query and rejects an unavailable captured model before interrupting', async () => {
  const f = await goalFixture();
  const before = await f.owner.read(f.sessionId);
  const interruptRoute = `/api/session/${f.sessionId}/interrupt?resume=true`;

  const resumed = await f.api(interruptRoute, 'POST');
  f.state.modelEnabled = false;
  const unavailable = await f.api(interruptRoute, 'POST');

  expect(resumed).toEqual({ status: 200, body: { interrupted: true } });
  expect(f.state.active[f.sessionId]).toEqual({ type: 'busy' });
  expect(f.interrupts.map((input) => input.query)).toEqual([{ resume: 'true' }]);
  expect(unavailable.status).toBe(409);
  expect((await f.owner.read(f.sessionId)).change.registration).toEqual(before.change.registration);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber.goal).toBeUndefined();
});

it.each(['authentication', 'directory', 'grant', 'archive', 'placement'])(
  'refuses owned reads and controls after %s admission fails without forwarding',
  async (failure) => {
    const f = await goalFixture();
    const options = { token: failure !== 'authentication', directory: failure === 'directory' ? '/fixture/other' : f.directory };
    if (failure === 'grant') await f.saveBot({ ...f.state.bot, projects: {} });
    if (failure === 'archive') f.state.archived = true;
    if (failure === 'placement') f.state.spaceGranted = false;

    const read = await f.api(`/api/session/${f.sessionId}`, 'GET', undefined, options);
    const pause = await f.api(route(f), 'POST', patch('paused'), options);
    const interrupt = await f.api(`/api/session/${f.sessionId}/interrupt`, 'POST', undefined, options);

    expect([read.status, pause.status, interrupt.status].every((status) => status >= 400)).toBe(true);
    expect(f.interrupts).toEqual([]);
    expect(f.state.sessions.get(f.sessionId).metadata.openchamber).toEqual({ retained: 'unchanged' });
  },
);

it('an admitted registration cannot control its replacement', async () => {
  const f = await goalFixture();
  const selected = await f.owner.read(f.sessionId);
  await f.api(route(f), 'POST', patch('paused'));

  await expect(f.owner.control({
    target: selected.target, registration: selected.change.registration, action: 'stop',
    changeId: 'stale-stop', signal: new AbortController().signal, isCurrent: () => true,
  })).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });

  expect(f.interrupts).toEqual([]);
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('paused');
});

it('unsupported goal edits refuse while ordinary session goals retain their metadata owner', async () => {
  const f = await goalFixture();
  const child = f.state.sessions.get(f.sessionId);
  expect(await f.api(route(f), 'POST', { patch: null })).toEqual({
    status: 400, body: { error: 'patch must be an object' },
  });
  expect(await f.api(route(f), 'POST', { patch: { openchamber: null } })).toEqual({
    status: 400, body: { code: 'BOT_INVALID_REQUEST' },
  });
  for (const value of [null, { objective: 'Replace the objective.' }, { status: 'complete', statusReason: 'marked by user' }]) {
    const refused = await f.api(route(f), 'POST', { patch: { openchamber: { goal: value } } });
    expect(refused.status).toBe(400);
  }
  const conditional = await f.api(route(f, '/compare-and-set'), 'POST', {
    expected: (await f.api(route(f))).body.metadata, patch: { openchamber: { goal: null } },
  });
  expect(conditional.status).toBe(409);
  const id = 'ses_ordinary';
  f.state.sessions.set(id, { id, location: { directory: '/fixture/ordinary' },
    metadata: { openchamber: { goal: { id: 'ordinary-goal', status: 'active' }, retained: true } } });

  const ordinary = await f.api(`/api/openchamber/sessions/${id}/metadata`, 'POST',
    { patch: { openchamber: { goal: { status: 'paused' } } } }, { directory: '/fixture/ordinary' });

  expect(ordinary).toEqual({ status: 200, body: { metadata: {
    openchamber: { goal: { id: 'ordinary-goal', status: 'paused' }, retained: true },
  } } });
  expect((await f.api(`/api/openchamber/sessions/${id}/metadata`, 'POST',
    { patch: null }, { directory: '/fixture/ordinary' })).status).toBe(400);
  expect(await f.api(`/api/openchamber/sessions/${id}/metadata`, 'POST',
    { patch: { openchamber: null } }, { directory: '/fixture/ordinary' })).toEqual({
    status: 200, body: { metadata: {} },
  });
  expect(child.metadata.openchamber).toEqual({ retained: 'unchanged' });
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('active');
});

it('uses the ordinary metadata parser for Pause/Resume and persists Pause before captured Stop', async () => {
  const f = await goalFixture();
  const before = await f.owner.read(f.sessionId);
  f.state.beforeSessionRead = async () => {
    const record = JSON.parse(await fs.readFile(recordFile(f), 'utf8'));
    const current = record.changes.at(-1);
    if (current.action === 'pause' && current.phase === 'applied') throw new Error('Post-Pause session read');
  };
  const paused = await f.api(route(f), 'POST', patch('paused'));
  f.state.beforeSessionRead = async () => {};
  expect(paused.status).toBe(200);
  expect(paused.body.metadata.openchamber.goal).toMatchObject({ id: before.goal.id, status: 'paused' });
  expect((await f.owner.read(f.sessionId)).change.registration.generation).toBe(2);
  expect(f.interrupts).toEqual([]);
  let atInterrupt;
  f.controls.beforeInterrupt = async () => {
    atInterrupt = JSON.parse(await fs.readFile(recordFile(f), 'utf8'));
  };

  const stopped = await f.api(`/api/session/${f.sessionId}/interrupt`, 'POST', {});
  const resumed = await f.api(route(f), 'POST', patch('active'));

  expect(stopped).toEqual({ status: 200, body: { interrupted: true } });
  expect(atInterrupt.changes.at(-1)).toMatchObject({ phase: 'applied', goal: { status: 'paused' } });
  expect(f.interrupts).toHaveLength(1);
  expect(f.interrupts[0].sessionId).toBe(f.sessionId);
  expect(decodeURIComponent(f.interrupts[0].headers['x-opencode-directory'])).toBe(f.directory);
  expect(resumed.body.metadata.openchamber.goal).toMatchObject({ id: before.goal.id, status: 'active', turnsUsed: 0, statusReason: 'resumed' });
  expect((await f.owner.read(f.sessionId)).change.registration.generation).toBe(3);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber).toEqual({ retained: 'unchanged' });
  const complete = f.next('goal', (record) => record.runtime?.goal.status === 'complete');
  f.state.answer = '{"all_done":true,"remaining":false,"needs_user":false}';
  f.completed(); f.emit();
  await vi.advanceTimersByTimeAsync(3_000);
  await complete;
  expect(f.state.prompts).toHaveLength(1);
});

it('preserves unrelated metadata and conditional pin writes while the goal stays with its host owner', async () => {
  const f = await goalFixture();
  const original = await f.api(route(f));
  const ordinary = await f.api(route(f), 'POST', { patch: { openchamber: { note: 'Calculator context.' } } });

  const conditional = await f.api(route(f, '/compare-and-set'), 'POST', {
    expected: ordinary.body.metadata, patch: { openchamber: { pins: ['calculator'] } },
  });
  const conflict = await f.api(route(f, '/compare-and-set'), 'POST', {
    expected: original.body.metadata, patch: { openchamber: { pins: ['stale'] } },
  });

  expect(ordinary.status).toBe(200);
  expect(conditional.status).toBe(200);
  expect(conditional.body.conflict).toBe(false);
  expect(conflict.body.conflict).toBe(true);
  expect(conflict.body.metadata.openchamber.pins).toEqual(['calculator']);
  expect(f.state.sessions.get(f.sessionId).metadata.openchamber).toEqual({
    retained: 'unchanged', note: 'Calculator context.', pins: ['calculator'],
  });
  expect(conditional.body.metadata.openchamber.goal).toEqual(original.body.metadata.openchamber.goal);
});
