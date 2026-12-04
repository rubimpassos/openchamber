import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { queueGoalFixture } from './work-queue-goals.test-support.js';
import { readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';

async function releaseUnsentClaim(create) {
  const f = await queueGoalFixture(create);
  await f.enqueue('Verify calculator addition.');
  const rename = fs.rename;
  const unlink = fs.unlink;
  let pause;
  let releaseForPause = false;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    const record = to.includes('/bots/work-goal-authority/') ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
    await rename(from, to);
    const entry = record?.attempts.at(-1);
    if (!pause && entry?.state === 'pending' && entry.attempt.kind === 'queued') {
      pause = f.owner.apply(f.sessionId, {
        action: 'pause', changeId: 'pause-after-claim', expected: entry.attempt.goal,
      });
      releaseForPause = true;
    }
  });
  vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
    await unlink(file);
    if (releaseForPause && file.includes('/bots/work-sessions/') && file.endsWith('.owner.lock')) {
      releaseForPause = false;
      await pause;
    }
  });

  await f.idle();
  vi.restoreAllMocks();

  expect(f.state.prompts).toEqual([]);
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([{ state: 'settled', outcome: { kind: 'known-unsent' } }]);
  const paused = (await f.composition.goals.read(f.sessionId)).change;
  expect(paused.goal.status).toBe('paused');
  await f.composition.goals.apply(f.sessionId, {
    action: 'resume', changeId: 'resume', expected: paused.registration,
  });
  await f.reopen();
  await f.flush();
  expect(f.state.prompts).toHaveLength(1);
  expect((await readGoalAttempts(f.dataDir, f.sessionId)).map(({ state, outcome }) => [state, outcome.kind]))
    .toEqual([['settled', 'known-unsent'], ['settled', 'submitted']]);
}

it('settles an exact unsent queued claim after Pause without granting the superseded generation another send', () => releaseUnsentClaim());

const copies = [];
afterEach(async () => { await Promise.all(copies.splice(0).map((copy) => fs.rm(copy, { recursive: true, force: true }))); });
it('the old-generation cleanup probe rejects a disposable ledger that strands the unsent claim', async () => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-queue-refund-mutant-');
  copies.push(copy);
  const layers = ['authority', 'owner', 'lifecycle', 'composition'].map((name) => path.join(copy, name));
  await Promise.all(layers.map((directory) => fs.mkdir(directory)));
  await mutationModule(layers[0], {
    module: './work-goal-authority.ts', name: 'known-unsent cleanup',
    from: 'if (!unsentQueue) assertCurrent(record, attempt.goal);',
    to: 'assertCurrent(record, attempt.goal);',
  });
  for (const [index, module, dependency] of [
    [1, 'work-goal-owner', 'work-goal-authority'],
    [2, 'work-goal-lifecycle', 'work-goal-owner'],
    [3, 'work-queue-goals', 'work-goal-lifecycle'],
  ]) {
    await mutationModule(layers[index], { module: `./${module}.ts`, name: 'private ledger composition',
      from: `'./${dependency}.js'`, to: JSON.stringify(pathToFileURL(path.join(layers[index - 1], 'correction-mutant.mjs')).href) });
  }
  const changed = await import(/* @vite-ignore */ pathToFileURL(path.join(layers[3], 'correction-mutant.mjs')).href);
  await expect(releaseUnsentClaim(changed.createBotWorkGoalQueues)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await releaseUnsentClaim();
});

async function rejectsWrongAcknowledgement(create) {
  const f = await queueGoalFixture(create);
  const queued = await f.enqueue('Verify calculator addition.');
  f.state.beforePrompt = async () => {
    f.state.promptReply = { id: 'msg_wrong', sessionID: f.sessionId, type: 'user' };
  };
  await f.idle();
  expect(await readGoalAttempts(f.dataDir, f.sessionId)).toMatchObject([{ state: 'settled', outcome: { kind: 'uncertain' } }]);
  expect((await (await f.queue()).sessionSnapshot(f.sessionId)).items[0].id).toBe(queued.itemId);
}

it('the native identity probe rejects a disposable dispatcher that accepts another user message', async () => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-queue-ack-mutant-');
  copies.push(copy);
  const layers = ['dispatch', 'lifecycle', 'composition'].map((name) => path.join(copy, name));
  await Promise.all(layers.map((directory) => fs.mkdir(directory)));
  await mutationModule(layers[0], {
    module: './work-goal-queued-dispatch.ts', name: 'native acknowledgement identity',
    from: 'id: z.literal(messageId)', to: 'id: z.string().min(1)',
  });
  for (const [index, module, dependency] of [
    [1, 'work-goal-lifecycle', 'work-goal-queued-dispatch'],
    [2, 'work-queue-goals', 'work-goal-lifecycle'],
  ]) {
    await mutationModule(layers[index], { module: `./${module}.ts`, name: 'private dispatcher composition',
      from: `'./${dependency}.js'`, to: JSON.stringify(pathToFileURL(path.join(layers[index - 1], 'correction-mutant.mjs')).href) });
  }
  const changed = await import(/* @vite-ignore */ pathToFileURL(path.join(layers[2], 'correction-mutant.mjs')).href);
  await expect(rejectsWrongAcknowledgement(changed.createBotWorkGoalQueues)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await rejectsWrongAcknowledgement();
});
