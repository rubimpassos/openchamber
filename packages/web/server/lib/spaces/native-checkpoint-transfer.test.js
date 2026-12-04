import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers, ID, transferFixture } from '../agent-server/space-transfer.fixture.js';
import { mutationModule } from '../bots/native-work-correction.test-support.js';
import { createCodeOut } from './code-out.js';
import { createSpaceCodeTransfer } from './host-code-transfer.js';

afterEach(cleanupTransfers);

async function checkpointTransfer(factory = createCodeOut) {
  const f = await transferFixture({ nativeCheckout: true });
  const state = { stalePeer: false };
  const place = { ...f.local.place, exec: (id, argv, options) =>
    f.local.place.exec(id, state.stalePeer ? argv.slice(0, -1) : argv, options) };
  const options = { git: f.host.git, place, dataDir: f.dataDir, environment: f.host.environment,
    temporaryDirectory: f.host.root, resolveNativeTransferSource: f.resolveNativeTransferSource };
  const owner = createSpaceCodeTransfer(options);
  const arrived = await owner.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const request = { ...f.input, spacePath: arrived.spacePath, parent: arrived.start };
  const codeOut = factory === createCodeOut ? owner.codeOut
    : factory({ ...options, checkpointStart: async () => arrived.start });
  const inside = f.local.local(arrived.spacePath);
  const resultRef = `refs/openchamber/spaces/${ID}/result`;
  return { ...f, owner, codeOut, request, state, inside, resultRef, options };
}

it.each([
  { limit: { maxTransferBytes: 1 }, code: 'result_transfer_too_large' },
  { limit: { maxChangedBytes: 1 }, code: 'result_too_large' },
  { limit: { maxChangedEntries: 1 }, code: 'result_too_many_changes' },
])('keeps the prior result and removes quarantine when bounded Code Out refuses $code', async ({ limit, code }) => {
  const f = await checkpointTransfer();
  const first = await f.codeOut.snapshotNativeCheckpoint(f.request);
  fs.writeFileSync(path.join(f.inside, 'ordinary-edit'), 'a small additional file\n');

  await expect(f.codeOut.snapshotNativeCheckpoint({ ...f.request, parent: first.result, ...limit }))
    .rejects.toMatchObject({ code });
  expect(f.g(['rev-parse', f.resultRef]).trim()).toBe(first.result);
  expect(f.g(['for-each-ref', '--format=%(objectname)', `refs/openchamber/spaces/${ID}/checkpoints/`]).trim()).toBe(first.result);
  expect(fs.readdirSync(f.host.root).filter((name) => name.startsWith('openchamber-code-out-'))).toEqual([]);
});

async function assertActualParent(factory = createCodeOut) {
  const f = await checkpointTransfer(factory);
  fs.writeFileSync(path.join(f.inside, 'regression.test.js'), 'throw new Error("regression");\n');
  const first = await f.codeOut.snapshotNativeCheckpoint(f.request);
  fs.writeFileSync(path.join(f.inside, 'old.js'), 'export const value = 2;\n');
  f.state.stalePeer = true;

  await expect(f.codeOut.snapshotNativeCheckpoint({ ...f.request, parent: first.result }))
    .rejects.toMatchObject({ code: 'native_checkpoint_parent_mismatch' });
  expect(f.g(['rev-parse', f.resultRef]).trim()).toBe(first.result);
  expect(f.g(['for-each-ref', '--format=%(objectname)', `refs/openchamber/spaces/${ID}/checkpoints/`]).trim()).toBe(first.result);
}

it('rejects an ordinary stale HEAD-parented Space answer before promoting or licensing it', async () => {
  await assertActualParent();
});

it('the actual-parent assertion fails without its host check and passes with the check', async () => {
  const f = await checkpointTransfer();
  const mutant = await mutationModule(f.host.root, { name: 'actual checkpoint parent', module: '../spaces/code-out.ts',
    from: 'if (capture) await requireCheckpointResult(g, { ...capture, result, quarantine });',
    to: 'if (false) await requireCheckpointResult(g, { ...capture, result, quarantine });' });

  await expect(assertActualParent(mutant.createCodeOut)).rejects.toMatchObject({ name: 'AssertionError' });
  await assertActualParent();
});

it('refuses ordinary project input and an owner without a native resolver before snapshotting', async () => {
  const f = await checkpointTransfer();
  const unavailable = createSpaceCodeTransfer({ git: f.host.git, place: f.local.place, dataDir: f.dataDir });

  await expect(f.owner.codeOut.snapshotNativeCheckpoint({ ...f.request, source: { kind: 'project', directory: f.repo } }))
    .rejects.toMatchObject({ code: 'agent_source_mismatch' });
  await expect(unavailable.codeOut.snapshotNativeCheckpoint(f.request)).rejects.toMatchObject({ code: 'agent_source_unavailable' });
  expect(f.host.sh(f.inside, ['for-each-ref', '--format=%(refname)', 'refs/openchamber/result'])).toBe('');
});

async function assertParentProvenance(factory = createCodeOut) {
  const f = await checkpointTransfer(factory);
  fs.writeFileSync(path.join(f.inside, 'ordinary-edit'), 'ordinary preview\n');
  const ordinary = await f.owner.codeOut.bringCodeOut(f.request);
  let failure;
  try { await f.codeOut.snapshotNativeCheckpoint({ ...f.request, parent: ordinary.result }); }
  catch (error) { failure = error; }

  expect(f.host.sh(f.inside, ['rev-parse', 'refs/openchamber/result']).trim()).toBe(ordinary.result);
  expect(failure).toMatchObject({ code: 'native_checkpoint_parent_invalid' });
}

it('the pre-effect provenance assertion fails without its check and passes with the check', async () => {
  const f = await checkpointTransfer();
  const mutant = await mutationModule(f.host.root, { name: 'checkpoint provenance', module: '../spaces/code-out.ts',
    from: 'if (capture) await requireCheckpointParent(g, capture);',
    to: 'if (false) await requireCheckpointParent(g, capture);' });

  await expect(assertParentProvenance(mutant.createCodeOut)).rejects.toMatchObject({ name: 'AssertionError' });
  await assertParentProvenance();
});

async function assertRetainedCheckpoint(factory = createCodeOut) {
  const f = await checkpointTransfer(factory);
  fs.writeFileSync(path.join(f.inside, 'regression.test.js'), 'throw new Error("regression");\n');
  const first = await f.codeOut.snapshotNativeCheckpoint(f.request);
  fs.writeFileSync(path.join(f.inside, 'old.js'), 'export const value = 2;\n');
  const ordinary = await f.owner.codeOut.bringCodeOut(f.request);
  const restarted = createSpaceCodeTransfer(f.options);
  const second = await restarted.codeOut.snapshotNativeCheckpoint({ ...f.request, parent: first.result });

  expect(second.result).not.toBe(ordinary.result);
  expect(f.g(['show', '-s', '--format=%P', second.result]).trim()).toBe(first.result);
}

it('keeps checkpoint provenance through an ordinary preview and host adapter reconstruction', async () => {
  await assertRetainedCheckpoint();
});

it('the retained-parent assertion fails without the private pin and passes with the pin', async () => {
  const f = await checkpointTransfer();
  const mutant = await mutationModule(f.host.root, { name: 'retained checkpoint', module: '../spaces/code-out.ts',
    from: 'if (capture) await rememberCheckpoint(g, { ...capture, result });',
    to: 'if (false) await rememberCheckpoint(g, { ...capture, result });' });

  await expect(assertRetainedCheckpoint(mutant.createCodeOut)).rejects.toMatchObject({ code: 'native_checkpoint_parent_invalid' });
  await assertRetainedCheckpoint();
});
