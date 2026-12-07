import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createSplitBotOwner } from './split-owner.js';
import { fixture } from './split-owner.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';

const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});
async function mutant(mutation) {
  const directory = await fs.mkdtemp('/tmp/opencode/split-main-admission-proof-');
  copies.push(directory);
  return (await mutationModule(directory, { module: './split-owner.ts', ...mutation })).createSplitBotOwner;
}
async function proveCanonicalLock(ownerFactory) {
  const f = await fixture({ ownerFactory });
  await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    const lock = path.join(f.dataDir, 'bots/main-sessions', `${digestMutationInput({ botId: f.bot.id })}.json.owner.lock`);
    await expect(withSourceControlFileLock(lock, async () => 'unexpected acquisition', { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
    expect(await recheck(f.main.sessionId)).toEqual(f.main);
  });
}
async function proveClosedScope(ownerFactory) {
  const f = await fixture({ ownerFactory });
  const retained = await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => recheck);
  await expect(retained(f.main.sessionId)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
}
async function proveBoundIdentity(ownerFactory) {
  const f = await fixture({ ownerFactory });
  await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    await expect(recheck('ses_foreign')).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  });
}

it('canonical lock exclusion goes red without the main owner and green with it', async () => {
  const changed = await mutant({
    name: 'canonical main owner lock',
    from: 'return capture ? mains.withCurrent(capture, () => operation(capture)) : null;',
    to: 'return capture ? operation(capture) : null;',
  });
  await expect(proveCanonicalLock(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await proveCanonicalLock(createSplitBotOwner);
});

it.each([
  ['released callback', proveClosedScope],
  ['different requested identity', proveBoundIdentity],
])('%s refusal goes red without the bound-scope check and green with it', async (_name, prove) => {
  const changed = await mutant({
    name: 'bound main admission scope',
    from: 'if (!held || requestedId !== capture.capture.session.sessionId)',
    to: 'if (false)',
  });
  await expect(prove(changed)).rejects.toMatchObject({ name: 'AssertionError' });
  await prove(createSplitBotOwner);
});
