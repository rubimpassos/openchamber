import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture, fittingLockControl } from './split-work-queue.test-support.js';
import { deferred, failWrite } from './work-goal-lifecycle.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotAdapterState } from './adapter-state.js';
import { z } from 'zod';
import { configureQueueGoalPeer } from './work-queue-goals.test-support.js';

it.each(['work', 'auxiliary'])('fits and persists a captured split %s goal through the existing durable owner', async (role) => {
  const f = await fixture();
  const sessionId = role === 'work' ? f.sessionId : await f.auxiliary();
  const composed = f.compose();
  try {
    const applied = await composed.goals.apply(sessionId, f.command());
    expect(applied.goal.status).toBe('active');
    expect(f.state.generations).toMatchObject([{ model: { providerID: 'granted', id: 'flash' },
      directory: encodeURIComponent(f.directory) }]);
    expect(await composed.goals.readObjective(sessionId)).toBe(f.state.answer);
    expect(f.state.sessions.get(sessionId).metadata).toEqual({});
  } finally { await composed.stop(); }
});

it('keeps the default split goal port closed', async () => {
  const f = await fixture();
  await expect(f.work.withGoalAdmission(f.sessionId, async () => 'unexpected')).rejects.toMatchObject({
    code: 'BOT_WORK_SCOPE_MISMATCH',
  });
  expect(f.state.generations).toEqual([]);
});

it.each(['disabled', 'grant', 'registration', 'main-archived', 'archived', 'stopped', 'provider', 'binding', 'unknown'])(
  'refuses %s split work before fitting', async (change) => {
    const f = await fixture();
    const composed = f.compose();
    let sessionId = f.sessionId;
    if (change === 'disabled') f.state.bot.enabled = false;
    if (change === 'grant') delete f.state.bot.projects[f.project.id];
    if (change === 'registration') f.projects.splice(1);
    if (change === 'main-archived') f.agent.sessions.get(f.main.sessionId).time = { archived: 1 };
    if (change === 'archived') f.state.sessions.get(sessionId).time.archived = 1;
    if (change === 'stopped') f.state.spaces.forEach((space) => { space.state = 'stopped'; });
    if (change === 'provider') f.state.bot.space = { grants: [{ kind: 'login', provider: 'other' }] };
    if (change === 'binding') await fs.rm(path.join(f.dataDir, 'bots/work-sessions',
      `${digestMutationInput({ sessionId })}.json`));
    if (change === 'unknown') sessionId = 'ses_unknown';
    try {
      await expect(composed.goals.apply(sessionId, f.command())).rejects.toBeInstanceOf(Error);
      expect(f.state.generations).toEqual([]);
      expect(f.state.objectives).toEqual([]);
    } finally { await composed.stop(); }
  },
);

it('rechecks current grants after the work lock waits without acquiring the main lock from work', async () => {
  const f = await fixture();
  const records = createBotAdapterState({ dataDir: f.dataDir, name: 'work-sessions', schema: z.unknown() });
  const entered = deferred();
  const release = deferred();
  const mainEntered = deferred();
  const holding = records.own({ sessionId: f.sessionId }, async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const port = f.work.splitQueueAdmission((id, operation) => f.withMainAdmission(id, async (admit) => {
    mainEntered.resolve();
    return operation(admit);
  }));
  const pending = port.withGoalAdmission(f.sessionId, async () => 'must not execute');
  const refused = expect(pending).rejects.toBeInstanceOf(Error);
  await mainEntered.promise;
  delete f.state.bot.projects[f.project.id];
  release.resolve();
  await holding;
  await refused;
  expect(f.state.generations).toEqual([]);
});

it('rechecks a retained captured fetch after its original work and main locks have released', async () => {
  const f = await fixture();
  const port = f.work.splitQueueAdmission(f.withMainAdmission);
  const retained = await port.withGoalAdmission(f.sessionId, async (scope) => scope.fetchImpl);
  delete f.state.bot.projects[f.project.id];
  await expect(retained('http://space.invalid/api/experimental/generate/text', {
    method: 'POST', body: JSON.stringify({ model: { providerID: 'granted', id: 'flash' }, prompt: 'Check' }),
  })).rejects.toBeInstanceOf(Error);
  expect(f.state.generations).toEqual([]);
});

it('refreshes native permissions once at the captured effect boundary', async () => {
  const f = await fixture();
  const port = f.work.splitQueueAdmission(f.withMainAdmission);
  const permissionUpdates = () => f.state.requests.filter((request) =>
    request.method === 'PATCH' && request.route === `/api/session/${f.sessionId}`).length;
  const before = permissionUpdates();

  const response = await port.withGoalAdmission(f.sessionId, (scope) =>
    scope.fetchImpl(`http://space.invalid/api/session/${f.sessionId}`));

  expect(response.status).toBe(200);
  expect(permissionUpdates() - before).toBe(1);
});

it('preserves the existing uncertain fitting claim across split owner reconstruction', async () => {
  const f = await fixture();
  let composed = f.compose();
  failWrite('work-goal-lifecycle', (record) => record.changes.at(-1).generated !== null);
  await expect(composed.goals.apply(f.sessionId, f.command())).rejects.toBeInstanceOf(Error);
  vi.restoreAllMocks();
  await composed.stop();
  composed = f.compose();
  try {
    await expect(composed.goals.recover(f.sessionId)).rejects.toBeInstanceOf(Error);
    expect(f.state.generations).toHaveLength(1);
    expect(f.state.objectives).toEqual([]);
  } finally { await composed.stop(); }
});

it('delivers a placed split queued goal once with its stable native queue identity', async () => {
  const f = await fixture();
  configureQueueGoalPeer(f);
  const composed = f.compose();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const queue = await composed.queues.forSession(f.sessionId);
    const item = await queue.enqueue(f.sessionId, f.directory, {
      content: 'Finish the calculator.', text: 'Finish the calculator.', attachments: [], context: [],
      sendConfig: { providerID: 'granted', modelID: 'flash' }, goal: { tokenBudget: 123 },
    });
    await composed.start();
    await vi.advanceTimersByTimeAsync(500);
    await queue.drain();
    await composed.drain();
    const goal = await composed.goals.read(f.sessionId);
    expect(goal.change.queueOperationId).toBe(`queue:${item.itemId}`);
    expect(f.state.prompts).toHaveLength(1);
    expect((await queue.sessionSnapshot(f.sessionId)).items).toEqual([]);
    expect(await composed.goals.isQueuedGoalDelivered(f.sessionId)).toBe(true);
  } finally { await composed.stop(); vi.useRealTimers(); }
});

it.each(['spaceId', 'providerID'])('refuses a queued split target with a different captured %s', async (field) => {
  const f = await fixture();
  const capture = await f.work.captureQueue(f.sessionId);
  const port = f.work.splitQueueAdmission(f.withMainAdmission);
  await expect(port.assertQueueDispatch({
    sessionId: f.sessionId, capture: { ...capture, [field]: field === 'spaceId' ? '111111111111' : 'other' },
  })).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.state.generations).toEqual([]);
});

it.each(['parentSessionId', 'sessionId'])('refuses an auxiliary with a changed private %s before inference', async (field) => {
  const f = await fixture();
  const sessionId = await f.auxiliary();
  const file = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId })}.json`);
  const binding = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...binding, [field]: 'ses_other' }));
  const composed = f.compose();
  try {
    await expect(composed.goals.apply(sessionId, f.command())).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
    expect(f.state.generations).toEqual([]);
  } finally { await composed.stop(); }
});

it('releases the split work and main locks while fitting awaits the provider response', async () => {
  expect(await fittingLockControl()).toMatchObject({ admitted: 'admitted', outcome: { value: { goal: { status: 'active' } } } });
});

it.each([
  { model: 'other/flash' },
  { sessionID: 'ses_other' },
])('refuses new split inference outside its captured execution scope %j', async (override) => {
  const f = await fixture();
  const composed = f.compose();
  f.state.respond = async ({ route }) => route === '/api/model' ? { status: 200, body: { data: [
    { id: 'flash', modelID: 'flash', providerID: 'granted', enabled: true, limit: { context: 64_000, output: 4_000 } },
    { id: 'flash', modelID: 'flash', providerID: 'other', enabled: true, limit: { context: 64_000, output: 4_000 } },
  ] } } : null;
  try {
    const active = await composed.goals.apply(f.sessionId, f.command('create', 'Finish the calculator.'));
    const inference = await composed.goals.inference(f.sessionId, {
      registration: active.registration, requestId: 'scope-check', kind: 'audit',
    });
    await expect(inference.generateSmallModelText({ prompt: 'Check the calculator.', ...override })).rejects.toBeInstanceOf(Error);
    expect(f.state.generations).toEqual([]);
  } finally { await composed.stop(); }
});

it('pins a split inference directory override to the captured Space', async () => {
  const f = await fixture();
  const composed = f.compose();
  try {
    const active = await composed.goals.apply(f.sessionId, f.command('create', 'Finish the calculator.'));
    const inference = await composed.goals.inference(f.sessionId, {
      registration: active.registration, requestId: 'directory-check', kind: 'audit',
    });
    await inference.generateSmallModelText({ prompt: 'Check the calculator.', directory: '/fixture/host' });
    expect(f.state.generations).toMatchObject([{ directory: encodeURIComponent(f.directory),
      model: { providerID: 'granted', id: 'flash' } }]);
  } finally { await composed.stop(); }
});
