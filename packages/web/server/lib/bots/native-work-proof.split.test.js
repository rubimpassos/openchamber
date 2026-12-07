import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { createLocalNativeWorkCorrectionBackend } from './native-work-correction-backend.js';
import { cleanupNativeCorrections, mutationModule } from './native-work-correction.test-support.js';
import { createNativeWorkProof } from './native-work-proof.js';
import { nativeProofFixture } from './native-work-proof.test-support.js';
import { BotServiceError } from './services/contracts.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

async function fixture(options) {
  const f = await nativeProofFixture(options);
  const backend = createLocalNativeWorkCorrectionBackend({
    dataDir: f.dataDir, admission: f.admission, checkouts: f.checkouts,
  });
  const capture = await backend.captureCurrent(f.sessionId);
  const correction = await f.build()(f.sessionId);
  const current = { capture, configuration: f.state.bot.proof, providerID: f.state.placement.providerID };
  const admission = { granted: true };
  f.state.local = false;
  const build = (overrides = {}, factory = createNativeWorkProof) => factory({
    correct: async () => correction,
    captureCurrent: async (id) => {
      if (id !== f.sessionId) throw new Error('Unadmitted split work');
      if (!admission.granted) throw new BotServiceError('BOT_PROJECT_ACCESS_REQUIRED', 'Split work access revoked');
      return current;
    },
    backend,
    getSpacesHost: () => f.proofState.ready ? f.proofHost : null,
    ...overrides,
  });
  return { ...f, current, correction, backend, splitAdmission: admission, buildSplitProof: build };
}

it('proves a prior corrected calculator through the split capture and inspection port', async () => {
  const f = await fixture();
  const primary = f.primaryState();
  f.current.configuration = { command: process.execPath, args: ['--no-warnings', '--test', '{files}'] };

  const result = await f.buildSplitProof()(f.sessionId);

  expect(result).toMatchObject({
    ...f.correction, execution: f.state.placement.capture, configuration: f.current.configuration,
    proof: { status: 'passed', testSha: f.testSha, fixSha: f.fixSha, command: process.execPath,
      args: ['--no-warnings', '--test', 'calc.test.cjs'], testExitCode: 1, fixExitCode: 0 },
  });
  expect(f.observations().map(({ head, value }) => ({ head, value }))).toEqual([
    { head: f.testSha, value: -1 }, { head: f.fixSha, value: 5 },
  ]);
  expect(f.proofState.executions).toBe(1);
  expect(f.state.exports).toBe(1);
  expect(f.primaryState()).toEqual(primary);
});

it.each(['configuration', 'capture', 'provider'])('rejects split %s changes during proof', async (change) => {
  const f = await fixture();
  f.proofState.afterExec = async () => {
    switch (change) {
      case 'configuration': f.current.configuration.args = ['--test', 'other.test.cjs']; break;
      case 'capture': f.current.capture = { ...f.current.capture, sourceDirectory: `${f.checkout.directory}-changed` }; break;
      case 'provider': f.current.providerID = 'another-provider'; break;
      default: throw new Error(`Unexpected split change: ${change}`);
    }
  };

  await expect(f.buildSplitProof()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_PROOF_CHANGED' });

  expect(f.proofState.executions).toBe(1);
});

it.each(['before', 'after'])('rejects a differing full split snapshot %s execution', async (when) => {
  const f = await fixture();
  let changed = when === 'before';
  f.proofState.afterExec = async () => { changed = true; };
  const inspect = async (capture, assertCurrent) => {
    const snapshot = await f.backend.inspect(capture, assertCurrent);
    return changed ? { ...snapshot, testFiles: ['other.test.cjs'] } : snapshot;
  };

  await expect(f.buildSplitProof({ backend: { inspect } })(f.sessionId))
    .rejects.toMatchObject({ code: 'BOT_GIT_HEAD_CHANGED' });

  expect(f.proofState.executions).toBe(when === 'before' ? 0 : 1);
});

it.each(['unconfigured', 'checkpoints', 'unavailable', 'failed'])('preserves split %s proof outcomes', async (outcome) => {
  const f = await fixture({ checkpoints: outcome !== 'checkpoints' });
  switch (outcome) {
    case 'unconfigured': f.current.configuration = null; break;
    case 'unavailable': f.current.configuration.command = '/unavailable/calculator-proof'; break;
    case 'failed': f.current.configuration.args = ['--test', 'missing.test.cjs']; break;
    case 'checkpoints': break;
    default: throw new Error(`Unexpected split outcome: ${outcome}`);
  }

  const result = await f.buildSplitProof()(f.sessionId);

  expect(result.proof.status).toBe({ unconfigured: 'absent', checkpoints: 'absent',
    unavailable: 'inconclusive', failed: 'failed' }[outcome]);
  expect(f.proofState.executions).toBe(['unconfigured', 'checkpoints'].includes(outcome) ? 0 : 1);
});

it.each(['unavailable', 'stopped', 'grant', 'unverified', 'association'])('refuses split %s before proof', async (change) => {
  const f = await fixture();
  switch (change) {
    case 'unavailable': f.proofState.ready = false; break;
    case 'stopped': await f.manager.stopSpace({ placeId: f.place.id, spaceId: f.current.capture.association.spaceId }); break;
    case 'grant': f.gatekeeper.readPolicy = async () => ({ grants: [] }); break;
    case 'unverified': f.proofHost.manager.verify = async () => ['unverified']; break;
    case 'association': f.correction.association = { ...f.correction.association, spaceId: 'ff'.repeat(6) }; break;
    default: throw new Error(`Unexpected split refusal: ${change}`);
  }

  await expect(f.buildSplitProof()(f.sessionId)).rejects.toMatchObject({
    code: { unavailable: 'BOT_ISOLATION_UNAVAILABLE', stopped: 'BOT_WORK_SPACE_UNAVAILABLE',
      grant: 'BOT_WORK_SPACE_UNAVAILABLE', unverified: 'BOT_WORK_SPACE_UNVERIFIED', association: 'BOT_WORK_SCOPE_MISMATCH' }[change],
  });

  expect(f.proofState.executions).toBe(0);
});

it.each(['before', 'after'])('honors trusted split admission loss %s execution', async (when) => {
  const f = await fixture();
  if (when === 'before') f.splitAdmission.granted = false;
  f.proofState.afterExec = async () => { f.splitAdmission.granted = false; };

  await expect(f.buildSplitProof()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });

  expect(f.proofState.executions).toBe(when === 'before' ? 0 : 1);
});

it('refuses split evidence when the captured Space grant disappears during execution', async () => {
  const f = await fixture();
  f.proofState.afterExec = async () => { f.gatekeeper.readPolicy = async () => ({ grants: [] }); };

  await expect(f.buildSplitProof()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_UNAVAILABLE' });

  expect(f.proofState.executions).toBe(1);
});

it('the split capture-change assertion fails without an immutable admitted capture', async () => {
  const f = await fixture();
  const { createNativeWorkProof: mutant } = await mutationModule(f.host.root, {
    module: './native-work-proof.ts', name: 'split capture clone',
    from: 'structuredClone(await port.captureCurrent(sessionId))', to: 'await port.captureCurrent(sessionId)',
  });
  const probe = async (fixture, factory) => {
    fixture.proofState.afterExec = async () => {
      fixture.current.capture = { ...fixture.current.capture, sourceDirectory: `${fixture.checkout.directory}-changed` };
    };
    await expect(fixture.buildSplitProof({}, factory)(fixture.sessionId))
      .rejects.toMatchObject({ code: 'BOT_NATIVE_PROOF_CHANGED' });
  };

  await expect(probe(f, mutant)).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(await fixture(), createNativeWorkProof);
});
