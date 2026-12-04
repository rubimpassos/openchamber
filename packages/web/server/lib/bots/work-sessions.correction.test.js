import path from 'node:path';
import fs from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { cleanupNativeCorrections, mutationModule, nativeCorrectionFixture } from './native-work-correction.test-support.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

async function assertWriterSerialized(f) {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  f.state.beforeBotRead = async () => { entered.resolve(); await released.promise; };
  const writer = f.allocation.beforeCreate(f.state.placement.capture.directory);
  await entered.promise;
  const ownerLock = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId: f.sessionId })}.json.owner.lock`);
  try {
    await expect(withSourceControlFileLock(ownerLock, async () => {}, { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
  } finally { released.resolve(); await writer; }

  const current = await f.work.withCorrectionAdmission(f.sessionId, async ({ work }) => work);
  expect(current).toEqual(await f.work.read(f.sessionId));
  expect(current.sessionId).toBe(f.sessionId);
}

it('serializes allocation replay with correction admission using the existing work owner lock', async () => {
  await assertWriterSerialized(await nativeCorrectionFixture());
});

it('reads the exact correction capture without taking the placement allocation owner lock', async () => {
  const f = await nativeCorrectionFixture();
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const ownerLock = path.join(f.dataDir, 'bots/work-space-placement',
    `${digestMutationInput({ rootSessionId: f.sessionId })}.json.owner.lock`);
  const allocation = withSourceControlFileLock(ownerLock, async () => { entered.resolve(); await released.promise; });
  await entered.promise;
  try {
    const current = await f.work.withCorrectionAdmission(f.sessionId, async ({ placement }) => placement);

    expect(current).toEqual(f.state.placement);
    expect(current.sourceDirectory).toBe(f.checkout.directory);
  } finally { released.resolve(); await allocation; }
});

async function assertBindingRetained(f) {
  const file = path.join(f.dataDir, 'bots/work-sessions', `${digestMutationInput({ sessionId: f.sessionId })}.json`);
  const captured = { ...await f.work.read(f.sessionId), parentSessionId: 'ses_different_owner' };
  await fs.writeFile(file, JSON.stringify(captured));

  await expect(f.allocation.beforeCreate(f.state.placement.capture.directory))
    .rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(await f.work.read(f.sessionId)).toEqual(captured);
}

it('retains a different existing work binding when an allocation callback replays', async () => {
  await assertBindingRetained(await nativeCorrectionFixture());
});

it.each([
  { name: 'allocation lock',
    from: 'beforeCreate: (directory) => records.own({ sessionId }, async () => {',
    to: 'beforeCreate: (directory) => (async (operation) => operation())(async () => {' },
  { name: 'immutable binding',
    from: "if (previous && digestMutationInput(previous) !== digestMutationInput(binding)) refuse('BOT_WORK_SCOPE_MISMATCH');",
    to: 'void previous;' },
])('the $name assertion fails without the writer protection and passes with it', async (mutation) => {
  const keeper = await nativeCorrectionFixture();
  const { createBotWorkSessions: changedOwner } = await mutationModule(keeper.host.root, { ...mutation, module: './work-sessions.ts' });
  const changed = await nativeCorrectionFixture('pr', undefined, changedOwner);
  const probe = mutation.name === 'allocation lock' ? assertWriterSerialized : assertBindingRetained;

  await expect(probe(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(keeper);
});
