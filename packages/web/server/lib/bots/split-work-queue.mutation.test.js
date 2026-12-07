import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { fixture, fittingLockControl } from './split-work-queue.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { createBotWorkSessions } from './work-sessions.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
async function mutant(mutation) {
  const directory = await fs.mkdtemp('/tmp/opencode/split-queue-proof-');
  copies.push(directory);
  const helper = path.join(directory, 'helper');
  const work = path.join(directory, 'work');
  await Promise.all([fs.mkdir(helper), fs.mkdir(work)]);
  await mutationModule(helper, { module: './split-work-dispatch.ts', ...mutation });
  return (await mutationModule(work, {
    module: './work-sessions.ts', name: 'disposable split admission',
    from: "'./split-work-dispatch.js'",
    to: JSON.stringify(pathToFileURL(path.join(helper, 'correction-mutant.mjs')).href),
  })).createBotWorkSessions;
}
async function proveSplitGoal(createWork) {
  const f = await fixture(createWork);
  const composed = f.compose();
  try {
    const applied = await composed.goals.apply(f.sessionId, f.command('create', 'Finish the calculator.'));
    expect(applied.goal.status).toBe('active');
  } finally { await composed.stop(); }
}
async function proveEffectRevalidation(createWork) {
  const f = await fixture(createWork);
  const port = f.work.splitQueueAdmission(f.withMainAdmission);
  await expect(port.withGoalAdmission(f.sessionId, async (scope) => {
    delete f.state.bot.projects[f.project.id];
    return scope.fetchImpl('http://space.invalid/api/experimental/generate/text', {
      method: 'POST', body: JSON.stringify({ model: { providerID: 'granted', id: 'flash' }, prompt: 'Check' }),
    });
  })).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  expect(f.state.generations).toEqual([]);
}

it('the split goal control goes red with the former local admission and green with the private port', async () => {
  const changed = await mutant({
    name: 'former local-only goal admission',
    from: 'withGoalAdmission: withAdmission, assertQueueDispatch: assertDispatch,',
    to: 'withGoalAdmission: async () => refuse(), assertQueueDispatch: assertDispatch,',
  });
  await expect(proveSplitGoal(changed)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  await proveSplitGoal(createBotWorkSessions);
});

it('revocation before a held effect goes red without revalidation and green with it', async () => {
  const changed = await mutant({
    name: 'current admission before captured effects',
    from: "assertCurrent('effect').then(() => space.fetchInCapturedSpace(input, init))",
    to: 'Promise.resolve().then(() => space.fetchInCapturedSpace(input, init))',
  });
  await expect(proveEffectRevalidation(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await proveEffectRevalidation(createBotWorkSessions);
});

it('concurrent goal admission goes red when fitting retains execution locks and green when released', async () => {
  const changed = await mutant({
    name: 'release execution admission before awaiting fitting',
    from: 'return current.fetchInCapturedSpace;\n        }).then((fetchInCapturedSpace) => fetchInCapturedSpace(input, init));',
    to: 'return current.fetchInCapturedSpace(input, init);\n        });',
  });
  await expect(fittingLockControl(changed)).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(await fittingLockControl(createBotWorkSessions)).toMatchObject({
    admitted: 'admitted', outcome: { value: { goal: { status: 'active' } } },
  });
});
