import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { fixture } from './work-goal-lifecycle.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { createBotWorkGoalLifecycle } from './work-goal-lifecycle.js';
import { botInputDigest } from './effect-owner.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function mutant(mutations) {
  const directory = await fs.mkdtemp('/tmp/opencode/work-goal-control-proof-');
  copies.push(directory);
  let module = './work-goal-controls.ts';
  for (const [index, mutation] of mutations.entries()) {
    const copy = path.join(directory, `control-${index}`);
    await fs.mkdir(copy);
    await mutationModule(copy, { module, name: 'captured goal control', ...mutation });
    module = pathToFileURL(path.join(copy, 'correction-mutant.mjs')).href;
  }
  const lifecycle = path.join(directory, 'lifecycle');
  await fs.mkdir(lifecycle);
  return (await mutationModule(lifecycle, {
    module: './work-goal-lifecycle.ts', name: 'disposable captured goal controls',
    from: "'./work-goal-controls.js'", to: JSON.stringify(module),
  })).createBotWorkGoalLifecycle;
}

async function controlFixture(create) {
  const f = await fixture(create);
  const active = await f.owner.apply(f.sessionId, f.command('create', 'Verify calculator zero.'));
  const selected = await f.owner.read(f.sessionId);
  return { ...f, active, target: selected.target };
}

const command = (f) => ({
  target: f.target, registration: f.active.registration, action: 'stop', changeId: 'stop',
  signal: new AbortController().signal, isCurrent: () => true,
});

async function preservesMetadata(create) {
  const f = await controlFixture(create);
  f.state.sessions.get(f.sessionId).metadata.other = { pin: 'calculator' };
  const projected = await f.owner.project(f.target);
  expect(projected.metadata).toMatchObject({
    other: { pin: 'calculator' }, openchamber: { retained: 'unchanged', goal: { status: 'active' } },
  });
}

async function pausesBeforeInterrupt(create) {
  const f = await controlFixture(create);
  let atInterrupt;
  f.state.respond = async ({ route }) => {
    if (!route.endsWith('/interrupt')) return null;
    const file = path.join(f.dataDir, 'bots/work-goal-lifecycle', `${botInputDigest({ sessionId: f.sessionId })}.json`);
    atInterrupt = JSON.parse(await fs.readFile(file, 'utf8')).changes.at(-1).goal;
    return { status: 200, body: { interrupted: true } };
  };
  await f.owner.control(command(f));
  expect(atInterrupt.status).toBe('paused');
}

async function stopsWithoutUnneededSessionRead(create) {
  const f = await controlFixture(create);
  let sessionReads = 0;
  f.state.beforeSessionRead = async () => {
    sessionReads += 1;
    if (sessionReads === 2) throw new Error('The preflight session read failed.');
  };
  f.state.respond = async ({ route }) => route.endsWith('/interrupt')
    ? { status: 200, body: { interrupted: true } } : null;
  const stopped = await f.owner.control(command(f)).then(
    (value) => ({ status: 'response', value }),
    () => ({ status: 'error' }),
  );

  expect(stopped.status).toBe('response');
  expect(stopped.value.interrupted).toBe(true);
  expect(stopped.value.session).toBeNull();
  expect(sessionReads).toBe(1);
  f.state.beforeSessionRead = async () => {};
  expect((await f.owner.read(f.sessionId)).goal.status).toBe('paused');
}

async function rejectsStaleControl(create) {
  const f = await controlFixture(create);
  await f.owner.apply(f.sessionId, { action: 'pause', changeId: 'pause', expected: f.active.registration });
  f.state.respond = async ({ route }) => route.endsWith('/interrupt')
    ? { status: 200, body: { interrupted: true } } : null;
  await expect(f.owner.control(command(f))).rejects.toMatchObject({ code: 'BOT_WORK_GOAL_LIFECYCLE_CHANGED' });
}

it.each([
   ['sibling metadata', preservesMetadata, [{
     from: 'return { ...metadata, openchamber: { ...namespace, goal: z.json().parse(goal) } };',
     to: 'return { openchamber: { goal: z.json().parse(goal) } };',
   }]],
   ['Pause before interrupt', pausesBeforeInterrupt, [{
     from: "case 'stop': action = !input.resume && selected.goal.status === 'active' ? 'pause' : null; break;",
     to: "case 'stop': action = null; break;",
   }]],
   ['Stop preflight session read', stopsWithoutUnneededSessionRead, [{
     from: 'return { goal, session: input.action === \'stop\' && !input.resume ? null : await readProjected(owner, scope, current) };',
     to: 'return { goal, session: await readProjected(owner, scope, current) };',
   }]],
   ['the selected registration', rejectsStaleControl, [
     { from: 'const current = await owner.assertCurrent(record, input.registration);', to: 'const current = record;' },
   ]],
])('the control proof detects removal of %s', async (_name, check, mutations) => {
  await expect(check(await mutant(mutations))).rejects.toMatchObject({ name: 'AssertionError' });
  await check(createBotWorkGoalLifecycle);
});
