import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { auditFixture, checkKnownUnsentDrain, checkEventReadDrain } from './work-goal-audit-host.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { createBotWorkGoalAuditHost } from './work-goal-audit-host.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
async function checkDirectory(createHost) {
  const f = await auditFixture({ createHost });
  f.state.requests = [];
  f.emit(f.event(), { directory: '/spaces/abcdef123456/other' });
  await f.flush();
  expect(f.state.requests).toEqual([]);
  f.emit();
  await f.flush();
  expect((await f.owner.readSessionMetadata(f.targetSessionId)).openchamber.goal.status).toBe('complete');
}

it('the captured-directory probe fails without its event check and passes with the host', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/goal-audit-proof-');
  copies.push(directory);
  const changed = await mutationModule(directory, {
    module: './work-goal-audit-host.ts', name: 'captured event directory',
    from: '|| event.directory !== target.capture.directory', to: '',
  });

  await expect(checkDirectory(changed.createBotWorkGoalAuditHost)).rejects.toMatchObject({ name: 'AssertionError' });
  await checkDirectory(createBotWorkGoalAuditHost);
});

it('the drain probe fails without waiting for the existing interruption transaction and passes with it', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/goal-audit-proof-');
  copies.push(directory);
  const runtimeDirectory = path.join(directory, 'runtime');
  const hostDirectory = path.join(directory, 'host');
  await Promise.all([fs.mkdir(runtimeDirectory), fs.mkdir(hostDirectory)]);
  await mutationModule(runtimeDirectory, {
    module: '../session-goal/runtime.ts', name: 'interruption write drain',
    from: 'await interruptions.drain();', to: '',
  });
  const changed = await mutationModule(hostDirectory, {
    module: './work-goal-audit-host.ts', name: 'disposable tick runtime',
    from: "'../session-goal/runtime.js'",
    to: JSON.stringify(pathToFileURL(path.join(runtimeDirectory, 'correction-mutant.mjs')).href),
  });

  await expect(checkKnownUnsentDrain(changed.createBotWorkGoalAuditHost)).rejects.toMatchObject({ name: 'AssertionError' });
  await checkKnownUnsentDrain(createBotWorkGoalAuditHost);
});

it('the event-read drain probe fails when shutdown omits an admitted read and passes with the runtime', async () => {
  const directory = await fs.mkdtemp('/tmp/opencode/goal-audit-proof-');
  copies.push(directory);
  const runtimeDirectory = path.join(directory, 'runtime');
  const hostDirectory = path.join(directory, 'host');
  await Promise.all([fs.mkdir(runtimeDirectory), fs.mkdir(hostDirectory)]);
  await mutationModule(runtimeDirectory, {
    module: '../session-goal/runtime.ts', name: 'event read drain',
    from: '[...inflight.values(), ...eventReads]', to: '[...inflight.values()]',
  });
  const changed = await mutationModule(hostDirectory, {
    module: './work-goal-audit-host.ts', name: 'disposable tick runtime',
    from: "'../session-goal/runtime.js'",
    to: JSON.stringify(pathToFileURL(path.join(runtimeDirectory, 'correction-mutant.mjs')).href),
  });

  await expect(checkEventReadDrain(changed.createBotWorkGoalAuditHost)).rejects.toMatchObject({ name: 'AssertionError' });
  await checkEventReadDrain(createBotWorkGoalAuditHost);
});
