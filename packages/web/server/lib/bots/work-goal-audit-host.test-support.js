import { afterEach, expect, vi } from 'vitest';
import { fixture } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { assistantRecord } from '../session-goal/runtime.fixture.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { botWorkGoalAttemptSchema } from './work-goal-authority.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { deferred } from './work-goal-lifecycle.test-support.js';

const hosts = [];
afterEach(async () => {
  for (const { host, events } of hosts.splice(0)) { host.stop(); await host.drain(); events.stop(); }
  vi.useRealTimers();
});
export async function auditFixture({ auxiliary = false, answer, policy = {}, tokenBudget = 123, createHost = createBotWorkGoalAuditHost, createLifecycle } = {}) {
  const f = await fixture(createLifecycle);
  let sessionId = f.sessionId;
  if (auxiliary) {
    const admission = await f.work.admit({ action: 'session.create', callerSessionId: sessionId, contextSessionId: sessionId,
      input: { prompt: 'Check the calculator.', ownWork: true } });
    const placed = await admission.creation.place({
      directory: '/fixture/project', selection: { model: { providerID: 'granted', modelID: 'flash' } },
    });
    sessionId = admission.creation.allocation.sessionId;
    await admission.creation.allocation.beforeCreate(placed.directory);
    f.state.sessions.set(sessionId, { id: sessionId, location: { directory: f.directory },
      metadata: { openchamber: { kind: 'operator-child', parentID: f.sessionId } }, time: { created: 1 } });
  }
  const objective = 'Finish the calculator and verify its sum.';
  const command = f.command('create', objective);
  command.preparation.tokenBudget = tokenBudget;
  const active = await f.owner.apply(sessionId, command);
  const report = assistantRecord({
    sessionID: sessionId, model: { providerID: 'granted', id: 'flash' },
    content: [{ type: 'text', text: 'The calculator is finished and its sum is verified.' }],
    time: { created: active.at + 1, completed: active.at + 2 },
    tokens: { input: 7, output: 3, cache: { read: 2, write: 0 } },
  });
  f.state.messages.set(sessionId, [report]);
  f.state.answer = answer ?? '{"all_done":true,"remaining":false,"needs_user":false}';
  f.state.settings = policy;
  const events = createGlobalMessageStreamHub({
    buildOpenCodeUrl: () => { throw new Error('No upstream event connection is needed'); },
    getOpenCodeAuthHeaders: () => ({}), deltaCoalesceWindowMs: 0,
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const host = await createHost({
    goals: f.owner, sessionId, registration: active.registration, events,
    timing: { idleQuietMs: 1, kickoffQuietMs: 1, recheckMs: 1_000 },
  });
  hosts.push({ host, events });
  let sequence = 0;
  const event = (type = 'session.execution.succeeded', overrides = {}) => ({
    id: `event-${++sequence}`, type, created: active.at + sequence,
    data: { sessionID: sessionId }, durable: { aggregateID: sessionId, seq: sequence }, ...overrides,
  });
  const emit = (payload = event(), context = {}) => events.injectEvent({
    payload, directory: f.directory, spaceId: f.state.spaces[0].id, ...context,
  });
  const flush = async () => { await vi.advanceTimersByTimeAsync(1); await host.drain(); };
  return { ...f, targetSessionId: sessionId, active, objective, report, events, host, event, emit, flush };
}

export async function readGoalAttempts(dataDir, sessionId) {
  const file = path.join(dataDir, 'bots/work-goal-authority', `${digestMutationInput({ sessionId })}.json`);
  return z.object({ attempts: z.array(z.object({
    state: z.enum(['pending', 'settled']), attempt: botWorkGoalAttemptSchema, outcome: z.unknown().optional(),
  })) }).parse(JSON.parse(await fs.readFile(file, 'utf8'))).attempts;
}

export async function checkKnownUnsentDrain(createHost = createBotWorkGoalAuditHost) {
  const f = await auditFixture({ createHost, answer: '{"all_done":false,"remaining":true,"needs_user":false}' });
  let reads = 0;
  f.state.beforeMessages = async () => { if (++reads === 2) f.state.modelEnabled = false; };
  const entered = deferred();
  const release = deferred();
  const completed = deferred();
  const rename = fs.rename;
  const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const record = to.includes('/bots/work-goal-lifecycle/') ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
    const refund = record?.runtime?.goal.turnsUsed === 0;
    if (refund) { entered.resolve(); await release.promise; }
    await rename(from, to);
    if (refund) completed.resolve();
  });
  try {
    f.emit();
    await vi.advanceTimersByTimeAsync(1);
    await entered.promise;
    f.host.stop();
    let drained = false;
    const pending = f.host.drain().then(() => { drained = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(drained).toBe(false);
    } finally { release.resolve(); await pending; await completed.promise; }
    expect(drained).toBe(true);
    expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal.turnsUsed).toBe(0);
    expect(f.state.requests.filter(({ route }) => route.endsWith('/prompt'))).toEqual([]);
  } finally { release.resolve(); spy.mockRestore(); }
}

export async function checkEventReadDrain(createHost = createBotWorkGoalAuditHost) {
  const entered = deferred();
  const release = deferred();
  const returned = deferred();
  const f = await auditFixture({ createHost: async ({ goals, ...options }) => createHost({
    ...options, goals: { ...goals, bindRuntime: async (...args) => {
      const bound = await goals.bindRuntime(...args);
      return { ...bound, readSessionMetadata: async (id) => {
        entered.resolve();
        await release.promise;
        try { return await bound.readSessionMetadata(id); }
        finally { returned.resolve(); }
      } };
    } },
  }) });
  f.emit(f.event('session.execution.started'));
  await entered.promise;
  f.host.stop();
  let drained = false;
  const pending = f.host.drain().then(() => { drained = true; });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
  } finally { release.resolve(); await returned.promise; await pending; }
  expect(drained).toBe(true);
}
