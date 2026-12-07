import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTransfers } from './space-transfer.fixture.js';
import { checkpointFixture, regressionTest, runCalculator } from './bot-service-native-checkpoint.test-support.js';
import { checkoutMutation } from './bot-service-native-checkout.test-support.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';

afterEach(cleanupTransfers);

async function pendingFixture(point = 'materialized') {
  const f = await checkpointFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  const regression = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.arrived.start });
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  const fixed = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: regression.result });
  const association = { spaceId: f.retained.spaceId, source: f.source };
  const adoption = { ...f.nativeRequest, association, resultSha: fixed.result };
  f.current.request = structuredClone(adoption);
  const file = `${f.repo}.json`;
  const rename = fsp.rename.bind(fsp);
  const interruption = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    const state = to === file ? JSON.parse(fs.readFileSync(from, 'utf8')).state : null;
    if (point === 'materialized' && state === 'ready') throw Object.assign(new Error('Controlled finalization failure'), { code: 'EIO' });
    await rename(from, to);
    if (point === 'intent' && state === 'adopting') throw Object.assign(new Error('Controlled persisted intent failure'), { code: 'EIO' });
  });
  try { await expect(f.port.adoptIsolated(adoption)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' }); }
  finally { interruption.mockRestore(); }
  const request = f.capture(regression.result, fixed.result, regression.result);
  f.current.request = structuredClone(request);
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).toBe('adopting');
  const admission = { readSettings: f.deps.readSettings, assertCurrent: async () => {} };
  return { ...f, file, association, adoption, regression, fixed, request, ownerAdmission: admission };
}

it.each(['intent', 'materialized'])('reads immutable evidence during %s adoption without changing the intent or either checkout', async (point) => {
  const f = await pendingFixture(point);
  const before = { ...f.state(), descriptor: fs.readFileSync(f.file, 'utf8') };

  expect(await f.port.readCheckpoint(f.request)).toEqual({
    source: f.source, ...f.request.checkpoint, testFiles: ['calculator.test.cjs'],
  });
  expect({ ...f.state(), descriptor: fs.readFileSync(f.file, 'utf8') }).toEqual(before);
  await expect(f.nativeOwner.resolve(f.nativeRequest)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  await expect(f.nativeOwner.inspect(f.nativeRequest, f.ownerAdmission)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  let entered = false;
  await expect(f.nativeOwner.withRead(f.nativeRequest, f.ownerAdmission, async () => { entered = true; }))
    .rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
  expect(entered).toBe(false);
  f.current.request = structuredClone(f.adoption);
  expect(await f.port.adoptIsolated(f.adoption)).toEqual({ headSha: f.fixed.result });
  expect((await runCalculator(f.repo)).code).toBe(0);
});

it.each(['result', 'space', 'stored-source', 'owner', 'missing', 'preparing', 'pin'])(
  'refuses %s mismatch without repairing the pending owner or checkout', async (change) => {
    const f = await pendingFixture();
    let request = structuredClone(f.request);
    let code;
    switch (change) {
      case 'result':
        request = f.capture(f.regression.result);
        code = 'BOT_ISOLATED_ADOPTION_PENDING';
        break;
      case 'space':
        request.checkpoint.spaceId = '111111111111';
        code = 'BOT_ISOLATED_SOURCE_MISMATCH';
        break;
      case 'stored-source': {
        const record = JSON.parse(fs.readFileSync(f.file, 'utf8'));
        record.adoption.association.source.sessionId = 'ses_other';
        fs.writeFileSync(f.file, JSON.stringify(record));
        code = 'BOT_ISOLATED_SOURCE_MISMATCH';
        break;
      }
      case 'owner':
        request.owner.botId = 'other';
        code = 'BOT_WORKTREE_OWNERSHIP';
        break;
      case 'missing':
        fs.renameSync(f.file, `${f.file}.retained`);
        code = 'BOT_WORKTREE_OWNERSHIP';
        break;
      case 'preparing': {
        const { adoption: _adoption, ...record } = JSON.parse(fs.readFileSync(f.file, 'utf8'));
        fs.writeFileSync(f.file, JSON.stringify({ ...record, state: 'preparing' }));
        code = 'BOT_WORKTREE_CREATE_UNSETTLED';
        break;
      }
      case 'pin':
        f.g(['update-ref', '-d', `refs/openchamber/spaces/${f.association.spaceId}/checkpoints/${f.fixed.result}`]);
        code = 'BOT_GIT_LOCAL_FAILED';
        break;
      default: throw new Error(`Unknown fixture state ${change}`);
    }
    f.current.request = structuredClone(request);
    const descriptor = fs.existsSync(f.file) ? fs.readFileSync(f.file, 'utf8') : null;
    const before = f.state();

    await expect(f.port.readCheckpoint(request)).rejects.toMatchObject({ code });
    expect(f.state()).toEqual(before);
    expect(fs.existsSync(f.file) ? fs.readFileSync(f.file, 'utf8') : null).toBe(descriptor);
  });

it('the exact pending-result refusal turns red without that owner check and passes with it', async () => {
  const f = await pendingFixture();
  const resultRef = `refs/openchamber/spaces/${f.association.spaceId}/result`;
  f.g(['update-ref', resultRef, f.regression.result]);
  const request = { ...f.adoption, resultSha: f.regression.result };
  const probe = (owner) => expect(owner.withCheckpointEvidence(request, f.ownerAdmission,
    async (binding) => f.host.sh(binding.directory, ['rev-parse', resultRef]).trim()))
    .rejects.toMatchObject({ code: 'BOT_ISOLATED_ADOPTION_PENDING' });
  await probe(f.nativeOwner);
  await checkoutMutation(f.host.root, { module: '../bots/production-worktree-checkpoint-read.ts',
    from: "if (record.adoption.resultSha !== request.resultSha) fail('BOT_ISOLATED_ADOPTION_PENDING');", to: '' });
  const helper = pathToFileURL(path.join(f.host.root, 'production-worktree-checkpoint-read-mutated.mjs')).href;
  const mutant = await checkoutMutation(f.host.root, { module: '../bots/production-worktree-owner.ts',
    from: "'./production-worktree-checkpoint-read.js'", to: JSON.stringify(helper) });

  await expect(probe(mutant.createNativeCheckoutOwner(f.dataDir))).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(f.nativeOwner);
});

it('holds the existing owner lock through evidence and releases it, with an unlocked-copy sensitivity control', async () => {
  const f = await pendingFixture();
  const lock = `${f.file}.lock`;
  const probe = (owner) => owner.withCheckpointEvidence(f.adoption, f.ownerAdmission, async (binding) => {
    await expect(withSourceControlFileLock(lock, async () => 'unexpected concurrent owner', { waitMs: 0 }))
      .rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
    return f.host.sh(binding.directory, ['rev-parse', `refs/openchamber/spaces/${f.association.spaceId}/result`]).trim();
  });
  expect(await probe(f.nativeOwner)).toBe(f.fixed.result);
  expect(await withSourceControlFileLock(lock, async () => 'released', { waitMs: 0 })).toBe('released');
  await checkoutMutation(f.host.root, { module: '../bots/production-worktree-checkpoint-read.ts',
    from: 'return owner.locked(request, async () => {',
    to: 'return (async (_request, operation) => operation())(request, async () => {' });
  const helper = pathToFileURL(path.join(f.host.root, 'production-worktree-checkpoint-read-mutated.mjs')).href;
  const mutant = await checkoutMutation(f.host.root, { module: '../bots/production-worktree-owner.ts',
    from: "'./production-worktree-checkpoint-read.js'", to: JSON.stringify(helper) });

  await expect(probe(mutant.createNativeCheckoutOwner(f.dataDir))).rejects.toMatchObject({ name: 'AssertionError' });
  expect(await probe(f.nativeOwner)).toBe(f.fixed.result);
});
