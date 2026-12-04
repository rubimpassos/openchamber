import { expect, it, vi } from 'vitest';
import { auditFixture } from './work-goal-audit-host.test-support.js';
import { buildSmallModelAuditPrompt } from '../session-goal/audit.js';
import { deferred } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';

it('audits a real captured idle completion and durably settles the same authoritative host goal', async () => {
  const f = await auditFixture();
  f.state.sessions.get(f.targetSessionId).metadata.openchamber.goal = {
    id: 'child-display-only', objective: 'A different child objective.', status: 'paused',
  };

  f.emit();
  await f.flush();

  const metadata = await f.reopen().readSessionMetadata(f.targetSessionId);
  expect(metadata.openchamber.goal).toMatchObject({
    id: f.active.goal.id, status: 'complete', statusReason: 'verified by audit',
    tokensUsed: 12, turnsUsed: 0, lastAccountedMessageID: f.report.id,
    evaluationProviderID: 'granted', evaluationModelID: 'flash',
  });
  expect(f.state.generations).toEqual([{
    prompt: buildSmallModelAuditPrompt({ objective: f.objective, answer: f.report.content[0].text }),
    model: { providerID: 'granted', id: 'flash' }, directory: encodeURIComponent(f.directory),
  }]);
  expect((await f.owner.read(f.targetSessionId)).change).toEqual(f.active);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it.each(['busy', 'child', 'job', 'shell', 'failed-read'])('preserves the goal while captured %s activity prevents audit', async (activity) => {
  const f = await auditFixture();
  switch (activity) {
    case 'busy': f.state.active = { [f.targetSessionId]: { type: 'busy' } }; break;
    case 'child':
      f.state.active = { ses_child: { type: 'busy' } };
      f.state.sessions.set('ses_child', { id: 'ses_child', parentID: f.targetSessionId, location: { directory: f.directory } });
      break;
    case 'job': f.state.jobs = [{ kind: 'subagent', sessionID: f.targetSessionId, status: 'running', time: { started: f.active.at } }]; break;
    case 'shell': f.state.jobs = [{ kind: 'shell', sessionID: f.targetSessionId, status: 'running', command: 'controlled check', time: { started: f.active.at } }]; break;
    case 'failed-read': f.state.activityFailure = true; break;
    default: throw new Error(`Unexpected activity ${activity}`);
  }
  f.emit();
  await f.flush();

  expect(f.state.generations).toEqual([]);
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(f.active.goal);
  f.state.active = {};
  f.state.jobs = [];
  f.state.activityFailure = false;
  f.emit();
  await f.flush();
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
  expect(f.state.generations).toHaveLength(1);
});

it.each(['space', 'directory', 'session', 'nested-directory'])('ignores a foreign %s event before captured reads', async (context) => {
  const f = await auditFixture();
  const payload = f.event();
  let scope = {};
  switch (context) {
    case 'space': scope = { spaceId: '123456abcdef' }; break;
    case 'directory': scope = { directory: '/spaces/abcdef123456/other' }; break;
    case 'session': payload.data.sessionID = 'ses_other'; payload.durable.aggregateID = 'ses_other'; break;
    case 'nested-directory': payload.location = { directory: '/spaces/abcdef123456/other' }; break;
    default: throw new Error(`Unexpected context ${context}`);
  }
  f.state.requests = [];

  f.emit(payload, scope);
  await f.flush();

  expect(f.state.requests).toEqual([]);
  expect(f.state.generations).toEqual([]);
  f.emit();
  await f.flush();
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
});

it('uses the real event owner to discard a stale idle replay after a newer busy boundary', async () => {
  const f = await auditFixture();
  const stale = f.event();
  f.emit(f.event('session.execution.started'));
  f.emit(stale);
  await f.flush();

  expect(f.state.generations).toEqual([]);
  expect(f.state.requests.filter(({ route }) => route === '/api/session/active')).toEqual([]);
  f.emit();
  await f.flush();
  expect(f.state.generations).toHaveLength(1);
});

it.each(['project', 'model', 'space', 'archived'])('rechecks current %s access and resumes only after it is restored', async (access) => {
  const f = await auditFixture();
  const bot = f.state.bot;
  switch (access) {
    case 'project': f.state.bot = { ...bot, projects: {} }; break;
    case 'model': f.state.modelEnabled = false; break;
    case 'space': f.state.spaceGranted = false; break;
    case 'archived': f.state.archived = true; break;
    default: throw new Error(`Unexpected access ${access}`);
  }
  f.emit();
  await f.flush();
  expect(f.state.generations).toEqual([]);
  f.state.bot = bot;
  f.state.modelEnabled = true;
  f.state.spaceGranted = true;
  f.state.archived = false;
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(f.active.goal);

  f.emit();
  await f.flush();

  expect(f.state.generations).toHaveLength(1);
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
});

it('continues remaining work once through the captured native prompt and retains its reservation', async () => {
  const f = await auditFixture({ answer: '{"all_done":false,"remaining":true,"needs_user":false}' });

  f.emit();
  await f.flush();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
    status: 'active', turnsUsed: 1, tokensUsed: 12, auditFailStreak: 0,
  });
  expect(f.state.prompts).toHaveLength(1);
  expect(f.state.generations).toHaveLength(1);
  f.emit();
  await f.flush();
  expect(f.state.generations).toHaveLength(1);
});

it('persists the existing blocked audit verdict in the same host goal', async () => {
  const f = await auditFixture({ answer: '{"all_done":false,"remaining":true,"needs_user":true}' });

  f.emit();
  await f.flush();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
    id: f.active.goal.id, status: 'blocked', statusReason: 'waiting for user input', turnsUsed: 0,
  });
  expect(f.state.requests.filter(({ route }) => route.endsWith('/prompt'))).toEqual([]);
});

it('preserves ordinary checker failure accounting without replaying an uncertain request', async () => {
  const f = await auditFixture();
  f.state.beforeGeneration = async () => { throw new Error('Controlled provider acknowledgement unavailable'); };

  f.emit();
  await f.flush();

  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
    status: 'active', turnsUsed: 0, auditFailStreak: 1,
  });
  f.emit();
  await f.flush();
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.requests.filter(({ route }) => route.endsWith('/prompt'))).toEqual([]);
});

it('does not commit an audit from before a same-ID Pause and Resume generation', async () => {
  const f = await auditFixture();
  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  f.emit();
  await vi.advanceTimersByTimeAsync(1);
  await entered.promise;
  const paused = await f.owner.apply(f.targetSessionId, {
    action: 'pause', changeId: 'pause', expected: f.active.registration,
  });
  const resumed = await f.owner.apply(f.targetSessionId, {
    action: 'resume', changeId: 'resume', expected: paused.registration,
  });
  release.resolve();
  await f.host.drain();
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(resumed.goal);
  f.state.beforeGeneration = async () => {};
  f.host.stop();
  const next = await createBotWorkGoalAuditHost({
    goals: f.owner, sessionId: f.targetSessionId, registration: resumed.registration, events: f.events,
    timing: { idleQuietMs: 1 },
  });
  try {
    f.emit();
    await vi.advanceTimersByTimeAsync(1);
    await next.drain();
    expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
      id: f.active.goal.id, status: 'complete',
    });
  } finally { next.stop(); await next.drain(); }
  expect(f.state.generations).toHaveLength(2);
});

it('audits an eligible native auxiliary without giving its root a goal', async () => {
  const f = await auditFixture({ auxiliary: true });

  f.emit();
  await f.flush();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
  expect((await f.owner.read(f.sessionId)).change).toBeNull();
  expect(f.state.generations).toHaveLength(1);
});
