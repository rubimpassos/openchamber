import { expect, it, vi } from 'vitest';
import { deferred } from './work-goal-lifecycle.test-support.js';
import { createBotWorkGoalQueues } from './work-queue-goals.js';
import { queueGoalFixture } from './work-queue-goals.test-support.js';

const realSetTimeout = setTimeout;
const remaining = '{"all_done":false,"remaining":true,"needs_user":false}';

async function pausesWhilePromptActivationIsPending(create = createBotWorkGoalQueues) {
  const activationEntered = deferred();
  const releaseActivation = deferred();
  const controlRead = deferred();
  const deadlines = [];
  let holdActivation = false;
  let observeControlRead = false;
  const holdPromptActivation = (options) => create({
    ...options,
    work: {
      ...options.work,
      withGoalAdmission: async (sessionId, operation) => {
        const value = await options.work.withGoalAdmission(sessionId, operation);
        if (holdActivation && value?.change) {
          holdActivation = false;
          activationEntered.resolve();
          await releaseActivation.promise;
        } else if (observeControlRead && value?.change) {
          controlRead.resolve();
        }
        return value;
      },
    },
  });
  const f = await queueGoalFixture(holdPromptActivation);
  f.state.beforePrompt = async () => { holdActivation = true; };
  try {
    await f.enqueue('Verify calculator addition with zero.');
    delete f.state.active[f.sessionId];
    f.emit();
    await vi.advanceTimersByTimeAsync(500);
    await (await f.queue()).drain();

    const activationReady = await Promise.race([
      activationEntered.promise.then(() => true),
      new Promise((resolve) => realSetTimeout(() => resolve(false), 2_000)),
    ]);
    expect(activationReady, 'queued prompt activation should still own the session operation').toBe(true);
    const active = await f.composition.goals.read(f.sessionId);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const deadline = new AbortController();
      deadlines.push(deadline);
      return deadline.signal;
    });
    observeControlRead = true;
    const control = f.composition.control(active.target, 'pause').then(
      (value) => ({ kind: 'response', value }), (error) => ({ kind: 'error', error }));
    const preflightReady = await Promise.race([
      controlRead.promise.then(() => true),
      new Promise((resolve) => realSetTimeout(() => resolve(false), 2_000)),
    ]);
    expect(preflightReady, 'Pause lifecycle read should finish while activation holds the operation queue').toBe(true);
    for (const deadline of deadlines) deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    releaseActivation.resolve();

    const result = await control;
    if (result.kind === 'error') expect(result.error).toMatchObject({ name: 'TimeoutError' });
    expect(result.kind, 'Pause should receive a fresh deadline after queued activation releases').toBe('response');
    if (result.kind === 'response') {
      expect(result.value.session.metadata.openchamber.goal).toMatchObject({
        id: active.goal.id, status: 'paused',
      });
    }
  } finally {
    releaseActivation.resolve();
    vi.restoreAllMocks();
  }
}

it('pauses a delivered queued goal while its prompt activation is pending', () => pausesWhilePromptActivationIsPending());

it('audits and continues a queued goal after Resume while its native prompt is still running', async () => {
  const f = await queueGoalFixture();
  await f.enqueue('Verify calculator addition with zero.');
  await f.idle();
  expect(f.state.active[f.sessionId]?.type).toBe('busy');
  const active = await f.composition.goals.read(f.sessionId);
  const paused = await f.composition.control(active.target, 'pause');
  expect(paused.session.metadata.openchamber.goal).toMatchObject({ status: 'paused' });
  const resumed = await f.composition.control(active.target, 'resume');
  expect(resumed.session.metadata.openchamber.goal).toMatchObject({ status: 'active' });
  await vi.advanceTimersByTimeAsync(10);
  await f.composition.drain();
  expect(f.state.generations).toHaveLength(0);

  const entered = deferred();
  const release = deferred();
  f.state.beforeGeneration = async () => { entered.resolve(); await release.promise; };
  f.state.answer = remaining;
  f.completed();
  f.emit('session.execution.succeeded', { directory: '' });
  try {
    await vi.advanceTimersByTimeAsync(10);
    const auditStarted = await Promise.race([
      entered.promise.then(() => true),
      new Promise((resolve) => realSetTimeout(() => resolve(false), 2_000)),
    ]);
    expect(auditStarted, 'resumed owner should audit the completed native turn').toBe(true);
  } finally {
    release.resolve();
  }

  await f.flush();
  expect(f.state.generations).toHaveLength(1);
  expect(f.state.prompts).toHaveLength(2);
  expect((await f.composition.goals.readSessionMetadata(f.sessionId)).openchamber.goal)
    .toMatchObject({ status: 'active', turnsUsed: 1 });
});
