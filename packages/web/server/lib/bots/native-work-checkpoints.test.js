import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { botGit } from './production-git.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { createLocalNativeWorkCorrectionBackend } from './native-work-correction-backend.js';
import { cleanupNativeCorrections } from './native-work-correction.test-support.js';
import { checkpointFixture, fixed, regression } from './native-work-checkpoints.test-support.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

it.each(['default', 'supplied'])('the %s backend seals one calculator round and adopts its exact fix without exporting again', async (mode) => {
  const f = await checkpointFixture();
  const build = () => f.build(mode === 'supplied' ? ({ admission, checkouts, ...options }) => createNativeWorkCorrection({
    ...options, backend: createLocalNativeWorkCorrectionBackend({ dataDir: options.dataDir, admission, checkouts }),
  }) : undefined);
  const primary = f.primaryState();
  const insideHead = f.insideGit(['rev-parse', 'HEAD']);
  const insideIndex = fs.readFileSync(path.join(f.inside, '.git/index'));
  f.write('value.test.js', regression);

  const first = await build().checkpoint(f.sessionId, 'regression');
  f.write('value.js', fixed);
  const fix = await build().checkpoint(f.sessionId, 'fix');
  f.write('value.js', 'export const value = 99;\n');
  const replay = await build().checkpoint(f.sessionId, 'regression');
  const corrected = await build()(f.sessionId);
  const ledger = fs.readFileSync(f.correctionFile());
  const retained = await build().readSealedCandidate({ sessionId: f.sessionId, resultSha: fix.resultSha });

  expect(first).toMatchObject({ phase: 'regression', parentSha: f.baseSha });
  expect(fix).toMatchObject({ phase: 'fix', parentSha: first.resultSha });
  expect(replay).toEqual(first);
  expect(await build().checkpoint(f.sessionId, 'fix')).toEqual(fix);
  expect(retained).toEqual(corrected);
  expect(fs.readFileSync(f.correctionFile())).toEqual(ledger);
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen(first.association.source)).toBe(true);
  expect(await botGit(f.checkout.directory, ['rev-list', '--parents', '-n', '1', first.resultSha]))
    .toBe(`${first.resultSha} ${f.baseSha}\n`);
  expect(await botGit(f.checkout.directory, ['rev-list', '--parents', '-n', '1', fix.resultSha]))
    .toBe(`${fix.resultSha} ${first.resultSha}\n`);
  expect(corrected).toMatchObject({ resultSha: fix.resultSha, association: fix.association,
    snapshot: { testSha: first.resultSha, fixSha: fix.resultSha, testFiles: ['value.test.js'] } });
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe(fixed);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.test.js'), 'utf8')).toBe(regression);
  expect(f.checkpointState.requests).toHaveLength(2);
  expect(f.state.exports).toBe(0);
  expect(f.insideGit(['rev-parse', 'HEAD'])).toBe(insideHead);
  expect(fs.readFileSync(path.join(f.inside, '.git/index'))).toEqual(insideIndex);
  expect(f.primaryState()).toEqual(primary);
});

it('refuses fix before regression without reserving a round or contacting the port', async () => {
  const f = await checkpointFixture();

  await expect(f.build().checkpoint(f.sessionId, 'fix')).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_ORDER' });

  expect(f.checkpointState.requests).toHaveLength(0);
  f.write('value.test.js', regression);
  expect((await f.build().checkpoint(f.sessionId, 'regression')).phase).toBe('regression');
});

it('leaves the ledger and checkout untouched when the checkpoint port is absent', async () => {
  const f = await checkpointFixture();
  const primary = f.primaryState();
  f.write('value.test.js', regression);

  await expect(f.build(undefined, null).checkpoint(f.sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_UNAVAILABLE' });

  expect(f.checkpointState.requests).toHaveLength(0);
  expect(f.primaryState()).toEqual(primary);
  expect(fs.existsSync(path.join(f.dataDir, 'bots/native-work-correction'))).toBe(false);
});

it.each(['empty', 'production', 'mixed'])('refuses a %s regression and retains its uncertain intent', async (change) => {
  const f = await checkpointFixture();
  if (change !== 'empty') f.write('value.js', fixed);
  if (change === 'mixed') {
    f.write('value.test.js', regression);
  }

  await expect(f.build().checkpoint(f.sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID' });

  await expect(f.build().checkpoint(f.sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
  expect(f.checkpointState.requests).toHaveLength(1);
});

it.each(['edit', 'delete', 'rename'])('refuses a fix that would %s the sealed regression file', async (change) => {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  const first = await f.build().checkpoint(f.sessionId, 'regression');
  f.write('value.js', fixed);
  switch (change) {
    case 'edit': f.write('value.test.js', regression.replace('5', '99')); break;
    case 'delete': fs.rmSync(path.join(f.inside, 'value.test.js')); break;
    case 'rename': fs.renameSync(path.join(f.inside, 'value.test.js'), path.join(f.inside, 'calculator.test.js')); break;
    default: throw new Error(`Unknown calculator change ${change}`);
  }

  await expect(f.build().checkpoint(f.sessionId, 'fix'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID' });

  expect(f.readRecord()).toMatchObject({ state: 'fix-exporting', regressionSha: first.resultSha });
  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_INCOMPLETE' });
});

it('refuses ordinary correction until both checkpoints are sealed', async () => {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  await f.build().checkpoint(f.sessionId, 'regression');

  await expect(f.build()(f.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_INCOMPLETE' });

  expect(f.state.exports).toBe(0);
  expect(await botGit(f.checkout.directory, ['rev-parse', 'HEAD'])).toBe(`${f.baseSha}\n`);
});
