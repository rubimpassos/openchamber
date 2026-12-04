import fs from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { auditFixture, checkKnownUnsentDrain, checkEventReadDrain } from './work-goal-audit-host.test-support.js';
import { deferred, failWrite } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';

it('settles a goal with no token budget while preserving its explicit null budget', async () => {
  const f = await auditFixture({ tokenBudget: null });

  f.emit();
  await f.flush();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
    status: 'complete', tokenBudget: null, tokensUsed: 12,
  });
});

it('preserves runtime accounting when lifecycle Pause and Resume advance generation', async () => {
  const f = await auditFixture({ tokenBudget: null, answer: '{"all_done":false,"remaining":true,"needs_user":false}' });
  f.emit();
  await f.flush();
  const paused = await f.owner.apply(f.targetSessionId, {
    action: 'pause', changeId: 'pause', expected: f.active.registration,
  });

  const resumed = await f.reopen().apply(f.targetSessionId, {
    action: 'resume', changeId: 'resume', expected: paused.registration,
  });

  expect(resumed.registration.generation).toBe(3);
  expect(resumed.goal).toMatchObject({
    id: f.active.goal.id, status: 'active', tokenBudget: null, tokensUsed: 12,
    lastAccountedMessageID: f.report.id, evaluationModelID: 'flash', turnsUsed: 0,
  });
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(resumed.goal);
  expect(f.state.generations).toHaveLength(1);
});

it('persists an ordinary captured interruption as Pause and discards the in-flight audit', async () => {
  const f = await auditFixture();
  const entered = deferred();
  const release = deferred();
  const paused = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  f.emit();
  await vi.advanceTimersByTimeAsync(1);
  await entered.promise;
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const record = to.includes('/bots/work-goal-lifecycle/') ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
    await rename(from, to);
    if (record?.runtime?.goal.status === 'paused') paused.resolve();
  });

  f.emit(f.event('session.execution.interrupted'));
  await paused.promise;
  release.resolve();
  await f.host.drain();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toMatchObject({
    id: f.active.goal.id, status: 'paused', statusReason: 'paused after abort', turnsUsed: 0,
  });
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.requests.filter(({ route }) => route.endsWith('/prompt'))).toEqual([]);
});

it('drains an admitted known-unsent refund even when stopped before that write finishes', async () => {
  await checkKnownUnsentDrain();
});

it('drains a metadata read started by a busy event before releasing its captured owner', async () => {
  await checkEventReadDrain();
});

it('recovers an active host goal through captured activity without enumerating child history', async () => {
  const f = await auditFixture();

  await f.host.recover();
  await f.flush();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.requests.filter(({ route }) => route === '/api/session')).toEqual([]);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('retains exact audit authority across host reconstruction instead of replaying the same tail', async () => {
  const f = await auditFixture({ answer: '{"all_done":false,"remaining":true,"needs_user":false}' });
  f.emit();
  await f.flush();
  const metadata = await f.reopen().readSessionMetadata(f.targetSessionId);
  f.host.stop();
  const restored = await createBotWorkGoalAuditHost({
    goals: f.reopen(), sessionId: f.targetSessionId, registration: f.active.registration, events: f.events,
    timing: { kickoffQuietMs: 1 },
  });
  try {
    await restored.recover();
    await vi.advanceTimersByTimeAsync(1);
    await restored.drain();

    expect(await f.reopen().readSessionMetadata(f.targetSessionId)).toEqual(metadata);
    expect(f.state.generations).toHaveLength(1);
  } finally { restored.stop(); await restored.drain(); }
});

it('preserves prior metadata after a failed verdict write and never repeats its model effect', async () => {
  const f = await auditFixture();
  failWrite('work-goal-lifecycle', (record) => record.runtime?.goal.status === 'complete');
  f.emit();
  await f.flush();
  vi.restoreAllMocks();

  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(f.active.goal);
  f.emit();
  await f.flush();

  expect(f.state.generations).toHaveLength(1);
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(f.active.goal);
});

it.each([
  { sessionGoalEnabled: false },
  { sessionGoalChecker: 'classifier' },
])('respects captured checker policy %j without a global or alternate-provider fallback', async (policy) => {
  const f = await auditFixture({ policy });

  f.emit();
  await f.flush();

  expect(f.state.generations).toEqual([]);
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal).toEqual(f.active.goal);
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
