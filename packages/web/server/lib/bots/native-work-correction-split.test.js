import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanupTransfers } from '../agent-server/space-transfer.fixture.js';
import { checkpointFixture, regressionTest, runCalculator } from '../agent-server/bot-service-native-checkpoint.test-support.js';
import { createAgentSnapshotReader } from '../spaces/agent-code-transfer.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { createSplitNativeWorkCorrectionBackend } from './native-work-correction-split.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import { checkoutMutation } from '../agent-server/bot-service-native-checkout.test-support.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

afterEach(cleanupTransfers);

async function splitFixture() {
  const f = await checkpointFixture();
  const capture = { ...f.nativeRequest, sourceDirectory: f.repo, spacePath: f.retained.spacePath,
    association: { spaceId: f.retained.spaceId, source: f.source } };
  const current = { capture: structuredClone(capture), allowed: true };
  const options = { upstream: f.upstream, readSnapshot: createAgentSnapshotReader(f.dependencies),
    captureCurrent: async (sessionId) => {
      if (!current.allowed || sessionId !== capture.owner.sessionId) throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH');
      return structuredClone(current.capture);
    } };
  const backend = createSplitNativeWorkCorrectionBackend(options);
  const exports = { checkpoints: 0, ordinary: 0 };
  const ledgerOptions = { dataDir: f.dependencies.dataDir, backend,
    exportResult: async (request) => {
      exports.ordinary++;
      return f.codeOut.bringCodeOut({ repository: request.sourceDirectory, spaceId: request.spaceId,
        spacePath: request.spacePath, source: request.source });
    },
    exportCheckpoint: async (request) => {
      exports.checkpoints++;
      return f.codeOut.snapshotNativeCheckpoint({ repository: request.sourceDirectory, spaceId: request.spaceId,
        spacePath: request.spacePath, source: request.source, parent: request.parentSha });
     } };
  const correction = () => createNativeWorkCorrection(ledgerOptions);
  return { ...f, capture, current, options, backend, exports, ledgerOptions, correction };
}

it('composes the existing ledger through split regression, fix, adoption and retained inspection', async () => {
  const f = await splitFixture();
  const sessionId = f.capture.owner.sessionId;
  const initial = await f.backend.captureCurrent(sessionId);
  await f.backend.resolve(initial);
  expect(await f.backend.readStart(initial)).toBe(f.arrived.start);
  const correction = f.correction();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  expect((await runCalculator(f.inside)).code).toBe(1);
  const regression = await correction.checkpoint(sessionId, 'regression');
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  expect((await runCalculator(f.inside)).code).toBe(0);
  const fixed = await correction.checkpoint(sessionId, 'fix');

  const result = await f.correction()(sessionId);

  expect(result).toMatchObject({ resultSha: fixed.resultSha, association: f.capture.association,
    snapshot: { testSha: regression.resultSha, fixSha: fixed.resultSha, headSha: fixed.resultSha } });
  expect((await runCalculator(f.repo)).code).toBe(0);
  expect(await f.correction().readSealedCandidate({ sessionId, resultSha: fixed.resultSha })).toEqual(result);
  expect(f.exports).toEqual({ checkpoints: 2, ordinary: 0 });
});

it('refuses an exact owner resolving to a different directory and rechecks the full capture after resolve', async () => {
  const f = await splitFixture();
  f.controls.reply = (reply) => ({ ...reply, directory: f.host.root });
  await expect(f.backend.resolve(f.capture)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  f.controls.reply = null;
  f.controls.after = async () => { f.current.capture.sourceDirectory = f.host.root; };

  await expect(f.backend.resolve(f.capture)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
});

it.each(['source', 'directory', 'space'])('checks %s correlation from the injected typed snapshot reader', async (field) => {
  const f = await splitFixture();
  const readSnapshot = f.options.readSnapshot;
  const backend = createSplitNativeWorkCorrectionBackend({ ...f.options, readSnapshot: async (request) => {
    const metadata = await readSnapshot(request);
    return field === 'source' ? { ...metadata, source: { ...f.source, sessionId: 'ses_other' } }
      : field === 'directory' ? { ...metadata, directory: f.host.root }
        : { ...metadata, ref: 'refs/openchamber/spaces/111111111111/start' };
  } });

  await expect(backend.readStart(f.capture)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
});

it('requires independent capture and ledger admission and preserves a failed reader without fallback', async () => {
  const f = await splitFixture();
  expect(() => createSplitNativeWorkCorrectionBackend({ ...f.options, captureCurrent: undefined })).toThrow(TypeError);
  expect(() => createSplitNativeWorkCorrectionBackend({ ...f.options, readSnapshot: undefined })).toThrow(TypeError);
  expect(() => f.backend.inspect(f.capture, undefined)).toThrow(TypeError);
  f.current.allowed = false;
  await expect(f.backend.readStart(f.capture)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  expect(f.requests).toEqual([]);
  f.current.allowed = true;
  const unavailable = botBoundaryError('BOT_EXECUTION_FAILED', 503);
  const backend = createSplitNativeWorkCorrectionBackend({ ...f.options, readSnapshot: async () => { throw unavailable; } });

  await expect(backend.readStart(f.capture)).rejects.toBe(unavailable);
  await expect(f.backend.inspect(f.capture, async () => { throw unavailable; })).rejects.toBe(unavailable);
  expect(f.requests).toEqual([]);
});

it('rejects another captured root and freezes a complete capture across the start read', async () => {
  const f = await splitFixture();
  const backend = createSplitNativeWorkCorrectionBackend({ ...f.options, captureCurrent: async () => ({
    ...f.capture, owner: { ...f.capture.owner, sessionId: 'ses_other' },
    association: { ...f.capture.association, source: { ...f.source, sessionId: 'ses_other' } },
  }) });
  await expect(backend.captureCurrent(f.capture.owner.sessionId)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  const input = structuredClone(f.capture);
  const readSnapshot = f.options.readSnapshot;
  const frozen = createSplitNativeWorkCorrectionBackend({ ...f.options, readSnapshot: async (request) => {
    input.sourceDirectory = f.host.root;
    input.spacePath = '/changed';
    input.association.source.sessionId = 'ses_changed';
    return readSnapshot(request);
  } });

  expect(await frozen.readStart(input)).toBe(f.arrived.start);
});

it('adopts a retained exact intent without pre-resolving it or exporting a replacement', async () => {
  const f = await splitFixture();
  fs.writeFileSync(path.join(f.inside, 'calculator.test.cjs'), regressionTest);
  const regression = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: f.arrived.start });
  fs.writeFileSync(path.join(f.inside, 'calculator.cjs'), 'module.exports = (a, b) => a + b;\n');
  const fixed = await f.codeOut.snapshotNativeCheckpoint({ ...f.retained, parent: regression.result });
  const request = { ...f.capture, resultSha: fixed.result };
  const rename = fsp.rename.bind(fsp);
  const file = `${f.repo}.json`;
  const interrupted = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to === file && JSON.parse(fs.readFileSync(file, 'utf8')).state === 'adopting') {
      throw Object.assign(new Error('Controlled persisted-intent interruption'), { code: 'EIO' });
    }
  });
  try { await expect(f.backend.adoptIsolated(request, async () => {})).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' }); }
  finally { interrupted.mockRestore(); }
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).state).toBe('adopting');
  await expect(f.backend.resolve(f.capture)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });

  expect(await createSplitNativeWorkCorrectionBackend(f.options).adoptIsolated(request, async () => {}))
    .toEqual({ headSha: fixed.result });
  expect((await runCalculator(f.repo)).code).toBe(0);
  expect(f.exports).toEqual({ checkpoints: 0, ordinary: 0 });
});

it.each(['candidate', 'exporting'])('keeps an existing explicit v1 %s intact when reconstructed without ordinary export', async (state) => {
  const f = await splitFixture();
  const sessionId = f.capture.owner.sessionId;
  const lost = new Error('Controlled v1 export reply loss');
  const legacy = createNativeWorkCorrection({ ...f.ledgerOptions, exportResult: async (request) => {
    const exported = await f.ledgerOptions.exportResult(request);
    if (state === 'exporting') throw lost;
    return exported;
  } });
  if (state === 'candidate') await legacy(sessionId);
  else await expect(legacy(sessionId)).rejects.toBe(lost);
  const file = path.join(f.dependencies.dataDir, 'bots/native-work-correction',
    `${digestMutationInput({ sessionId })}.json`);
  const retained = fs.readFileSync(file);
  const requests = f.requests.length;
  const checkpointOnly = createNativeWorkCorrection({ dataDir: f.dependencies.dataDir, backend: f.backend,
    exportCheckpoint: f.ledgerOptions.exportCheckpoint });

  await expect(checkpointOnly(sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
  await expect(checkpointOnly.checkpoint(sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_CONFLICT' });

  expect(fs.readFileSync(file)).toEqual(retained);
  expect(f.requests).toHaveLength(requests);
  expect(f.exports).toEqual({ checkpoints: 0, ordinary: 1 });
});

it.each([
  { state: 'fresh', from: "if (!exportResult) return refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');", to: 'void exportResult;' },
  { state: 'candidate', from: "if (record.version === 1 && !options.exportResult) refuse('BOT_NATIVE_CORRECTION_UNAVAILABLE');", to: 'void record;' },
])('detects removal of checkpoint-only $state refusal in a disposable ledger', async (mutation) => {
  const probe = async (f, factory) => {
    if (mutation.state === 'candidate') await f.correction()(f.capture.owner.sessionId);
    const operation = factory({ dataDir: f.dependencies.dataDir, backend: f.backend,
      exportCheckpoint: f.ledgerOptions.exportCheckpoint });
    const requests = f.requests.length;
    await expect(operation(f.capture.owner.sessionId)).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_UNAVAILABLE' });
    expect(f.requests).toHaveLength(requests);
  };
  const changed = await splitFixture();
  const mutant = await checkoutMutation(changed.host.root, {
    module: '../bots/native-work-correction.ts', from: mutation.from, to: mutation.to,
  });

  await expect(probe(changed, mutant.createNativeWorkCorrection)).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(await splitFixture(), createNativeWorkCorrection);
});

it('the full capture refusal turns red without its comparison and passes with it', async () => {
  const f = await splitFixture();
  const probe = async (backend) => {
    f.current.capture = structuredClone(f.capture);
    f.controls.after = async () => { f.current.capture.spacePath = '/another-placement'; };
    await expect(backend.inspect(f.capture, async () => {})).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });
  };
  await probe(f.backend);
  const mutant = await checkoutMutation(f.host.root, { module: '../bots/native-work-correction-split.ts',
    from: 'JSON.stringify(await captureCurrent(capture.owner.sessionId)) !== JSON.stringify(capture)',
    to: 'false' });

  await expect(probe(mutant.createSplitNativeWorkCorrectionBackend(f.options))).rejects.toMatchObject({ name: 'AssertionError' });
  await probe(f.backend);
});
