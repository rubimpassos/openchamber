import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { cleanupNativeCorrections, SPACE_ID } from './native-work-correction.test-support.js';
import { checkpointFixture, fixed, regression } from './native-work-checkpoints.test-support.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { createNativeWorkJudgment } from './native-work-judgment.js';
import { captureNativeReviewCandidate } from './native-work-review-candidate.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

async function fixture() {
  const f = await checkpointFixture();
  const checkout = f.checkout;
  if (!checkout) throw new Error('The controlled native checkout was not allocated');
  const calls = { adoptions: 0 };
  const build = () => f.build((options) => createNativeWorkCorrection({
    ...options, checkouts: { ...options.checkouts, adoptIsolated: async (request, admission) => {
      calls.adoptions += 1;
      return options.checkouts.adoptIsolated(request, admission);
    } },
  }));
  const ledgerFile = path.join(f.dataDir, 'bots/native-work-correction', `${digest({ sessionId: f.sessionId })}.json`);
  const effects = () => ({
    adoptions: calls.adoptions, exports: f.state.exports, checkpoints: f.checkpointState.requests.length,
    head: f.host.sh(checkout.directory, ['rev-parse', 'HEAD']),
    index: fs.readFileSync(path.join(checkout.gitDirectory, 'index')),
    ledger: fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile) : null,
  });
  const seal = async () => {
    f.write('value.test.js', regression);
    const test = await build().checkpoint(f.sessionId, 'regression');
    f.write('value.js', fixed);
    const fix = await build().checkpoint(f.sessionId, 'fix');
    return { test, fix };
  };
  return { ...f, checkout, calls, build, seal, effects, ledgerFile };
}

it('supplies the bounded review source from a reconstructed sealed and already-adopted native candidate', async () => {
  // Given actual checkpoint, transfer, correction and checkout owners on disposable Git.
  const f = await fixture();
  const { fix } = await f.seal();
  const adopted = await f.build()(f.sessionId);
  f.write('value.js', 'export const value = 99;\n');
  const before = f.effects();
  const judgment = createNativeWorkJudgment({ dataDir: f.dataDir, admission: {
    withCurrent: (sessionId, operation) => f.admission.withCurrent(sessionId, (current) => {
      if (current.placement.state !== 'ready') throw new Error('The controlled placement is unavailable');
      return operation({ local: current.local, bot: f.state.bot, work: current.work,
        approvals: {}, artifacts: [], candidate: { ...adopted, execution: current.placement.capture,
          configuration: null, proof: { status: 'absent', reason: 'Retained reading executes no tests' } } });
    }),
    readVerifiedResult: async () => { throw new Error('This source fixture starts no reviewer'); },
  } });
  const context = await judgment.context(f.sessionId);
  /** @type {import('./native-work-review-candidate.js').NativeWorkReviewCandidateSource} */
  const source = {
    kind: 'host-diff', id: 'local-native-correction', read: f.build().readSealedCandidate,
  };

  // When the actual host-diff consumer requests the sealed evidence.
  const view = await captureNativeReviewCandidate(source, context);

  // Then the host snapshot supplies the fix, independently of later Space files.
  expect(view).toEqual({ kind: 'host-diff', sourceId: source.id,
    headSha: fix.resultSha, baseSha: adopted.snapshot.baseSha, snapshotDigest: digest(adopted.snapshot) });
  expect(adopted.snapshot.diff).toContain('+export const value = 2 + 3;');
  expect(adopted.snapshot.diff).not.toContain('99');
  expect(f.effects()).toEqual(before);
});

const incomplete = ['missing', 'regression', 'fix-exporting', 'legacy-v1'];
it.each(incomplete)('refuses %s evidence without producing or repairing a candidate', async (state) => {
  const f = await fixture();
  let resultSha = f.baseSha;
  switch (state) {
    case 'missing': break;
    case 'regression':
      f.write('value.test.js', regression);
      resultSha = (await f.build().checkpoint(f.sessionId, 'regression')).resultSha;
      break;
    case 'fix-exporting':
      f.write('value.test.js', regression);
      await f.build().checkpoint(f.sessionId, 'regression');
      f.write('value.js', fixed);
      f.checkpointState.after = async () => { throw new Error('Controlled lost fix receipt'); };
      await expect(f.build().checkpoint(f.sessionId, 'fix')).rejects.toThrow('Controlled lost fix receipt');
      break;
    case 'legacy-v1':
      f.write('value.js', fixed);
      resultSha = (await f.build()(f.sessionId)).resultSha;
      break;
    default: throw new Error(`Unexpected checkpoint state: ${state}`);
  }
  const before = f.effects();

  await expect(f.build().readSealedCandidate({ sessionId: f.sessionId, resultSha }))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_SEALED_CANDIDATE_REQUIRED' });

  expect(f.effects()).toEqual(before);
});

it('refuses an unadopted sealed fix without adopting it', async () => {
  const f = await fixture();
  const { fix } = await f.seal();
  const before = f.effects();

  await expect(f.build().readSealedCandidate({ sessionId: f.sessionId, resultSha: fix.resultSha }))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_SEALED_CANDIDATE_NOT_ADOPTED' });

  expect(f.effects()).toEqual(before);
});

const changes = ['requested-result', 'newer-checkout', 'promotion', 'capture', 'access-loss'];
it.each(changes)('refuses %s while retaining the exact ledger and checkout', async (change) => {
  const f = await fixture();
  const { test, fix } = await f.seal();
  await f.build()(f.sessionId);
  let resultSha = fix.resultSha;
  let code = '';
  switch (change) {
    case 'requested-result': resultSha = test.resultSha; code = 'BOT_NATIVE_SEALED_CANDIDATE_CHANGED'; break;
    case 'newer-checkout':
      fs.writeFileSync(path.join(f.checkout.directory, 'later-note'), 'A later unrelated change\n');
      f.host.sh(f.checkout.directory, ['add', 'later-note']);
      f.host.sh(f.checkout.directory, ['commit', '-m', 'Later calculator work']);
      code = 'BOT_NATIVE_SEALED_CANDIDATE_NOT_ADOPTED';
      break;
    case 'promotion':
      f.host.sh(f.checkout.directory, ['update-ref', `refs/openchamber/spaces/${SPACE_ID}/result`, test.resultSha]);
      code = 'BOT_ISOLATED_RESULT_NOT_PROMOTED';
      break;
    case 'capture': {
      const record = f.readRecord();
      fs.writeFileSync(f.ledgerFile, JSON.stringify({ ...record, capture: { ...record.capture, spacePath: '/other-calculator' } }));
      code = 'BOT_WORK_SCOPE_MISMATCH';
      break;
    }
    case 'access-loss': f.state.bot.enabled = false; code = 'BOT_PROJECT_ACCESS_REQUIRED'; break;
    default: throw new Error(`Unexpected candidate change: ${change}`);
  }
  const before = f.effects();
  const reading = f.build().readSealedCandidate({ sessionId: f.sessionId, resultSha });

  await expect(reading).rejects.toMatchObject({ code });

  expect(f.effects()).toEqual(before);
});

it('preserves an unreadable retained ledger without producing another candidate', async () => {
  const f = await fixture();
  const { fix } = await f.seal();
  await f.build()(f.sessionId);
  fs.writeFileSync(f.ledgerFile, '{unreadable');
  const before = f.effects();

  await expect(f.build().readSealedCandidate({ sessionId: f.sessionId, resultSha: fix.resultSha }))
    .rejects.toBeInstanceOf(SyntaxError);

  expect(f.effects()).toEqual(before);
});
