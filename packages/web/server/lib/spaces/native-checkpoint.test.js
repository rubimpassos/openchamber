import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupNativeCorrections, nativeCorrectionFixture, SPACE_ID } from '../bots/native-work-correction.test-support.js';
import { removeTestHosts } from './code-in-bait.js';
import { createCodeOut } from './code-out.js';
import { createSpaceJourney } from './journey.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

const captureFor = (f) => ({ spaceId: SPACE_ID, sourceDirectory: f.checkout.directory,
  spacePath: f.state.placement.capture.directory, source: f.state.placement.source });
const checkoutGit = (f, args) => f.host.sh(f.checkout.directory, args);
const checkoutIndex = (f) => fs.readFileSync(checkoutGit(f, ['rev-parse', '--git-path', 'index']).trim());
const insideState = (f) => ({ head: f.insideGit(['rev-parse', 'HEAD']), index: fs.readFileSync(path.join(f.inside, '.git/index')),
  status: f.insideGit(['status', '--porcelain=v1', '-z']), value: fs.readFileSync(path.join(f.inside, 'value.js')),
  test: fs.readFileSync(path.join(f.inside, 'value.test.js')) });
const regressionText = 'import { value } from "./value.js";\nif (value !== 2) throw new Error("Expected 2");\n';
const fixText = 'export const value = 2;\n';

it('records distinct regression and fix snapshots with the supplied verified parent while preserving both checkouts', async () => {
  const f = await nativeCorrectionFixture();
  const primary = f.primaryState();
  const head = checkoutGit(f, ['rev-parse', 'HEAD']).trim();
  const index = checkoutIndex(f);
  const capture = captureFor(f);
  fs.writeFileSync(path.join(f.inside, 'value.test.js'), 'staged test draft\n');
  f.insideGit(['add', 'value.test.js']);
  fs.writeFileSync(path.join(f.inside, 'value.test.js'), regressionText);
  const regressionState = insideState(f);

  const regression = await f.journey.snapshotNativeCheckpoint({ ...capture, parent: f.baseSha });
  expect(insideState(f)).toEqual(regressionState);
  fs.writeFileSync(path.join(f.inside, 'value.js'), fixText);
  const fixState = insideState(f);
  const fixed = await f.journey.snapshotNativeCheckpoint({ ...capture, parent: regression.result });

  expect(regression.association).toEqual({ spaceId: SPACE_ID, source: capture.source });
  expect(fixed.association).toEqual(regression.association);
  expect(regression.parent).toBe(f.baseSha);
  expect(fixed.parent).toBe(regression.result);
  expect(regression.result).not.toBe(fixed.result);
  expect(checkoutGit(f, ['show', '-s', '--format=%P', regression.result]).trim()).toBe(f.baseSha);
  expect(checkoutGit(f, ['show', '-s', '--format=%P', fixed.result]).trim()).toBe(regression.result);
  expect(checkoutGit(f, ['show', `${regression.result}:value.js`])).toBe('export const value = 1;\n');
  expect(checkoutGit(f, ['show', `${fixed.result}:value.js`])).toBe(fixText);
  for (const commit of [regression.result, fixed.result]) {
    expect(checkoutGit(f, ['show', `${commit}:value.test.js`])).toBe(regressionText);
    expect(checkoutGit(f, ['rev-parse', `refs/openchamber/spaces/${SPACE_ID}/checkpoints/${commit}`]).trim()).toBe(commit);
  }
  expect(insideState(f)).toEqual(fixState);
  expect(checkoutGit(f, ['rev-parse', 'HEAD']).trim()).toBe(head);
  expect(checkoutIndex(f)).toEqual(index);
  expect(fs.readFileSync(path.join(f.checkout.directory, 'value.js'), 'utf8')).toBe('export const value = 1;\n');
  expect(fs.existsSync(path.join(f.checkout.directory, 'value.test.js'))).toBe(false);
  expect(f.primaryState()).toEqual(primary);
  expect(f.state.applyDescriptions).toBe(0);
});

it('keeps ordinary preview snapshots parented to Space HEAD even after another preview', async () => {
  const f = await nativeCorrectionFixture();
  fs.writeFileSync(path.join(f.inside, 'value.test.js'), regressionText);
  const first = await f.journey.previewApply(SPACE_ID);
  fs.writeFileSync(path.join(f.inside, 'value.js'), fixText);
  const second = await f.journey.previewApply(SPACE_ID);

  expect(first.result).not.toBe(second.result);
  expect(checkoutGit(f, ['show', '-s', '--format=%P', first.result]).trim()).toBe(f.baseSha);
  expect(checkoutGit(f, ['show', '-s', '--format=%P', second.result]).trim()).toBe(f.baseSha);
});

it.each([undefined, null, 42, 'HEAD', 'abc', 'A'.repeat(40), 'f'.repeat(40), '0'.repeat(40), `${'a'.repeat(40)}\n`])
  ('refuses an unverified parent %s before a Space snapshot', async (parent) => {
    const f = await nativeCorrectionFixture();
    await expect(f.journey.snapshotNativeCheckpoint({ ...captureFor(f), parent }))
      .rejects.toMatchObject({ code: 'native_checkpoint_parent_invalid' });
    expect(f.insideGit(['for-each-ref', '--format=%(refname)', 'refs/openchamber/result'])).toBe('');
    expect(checkoutGit(f, ['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${SPACE_ID}/checkpoints/`])).toBe('');
  });

it('refuses an ordinary promoted result as a checkpoint parent', async () => {
  const f = await nativeCorrectionFixture();
  fs.writeFileSync(path.join(f.inside, 'value.js'), fixText);
  const ordinary = await f.journey.exportNativeResult(captureFor(f));

  await expect(f.journey.snapshotNativeCheckpoint({ ...captureFor(f), parent: ordinary.result }))
    .rejects.toMatchObject({ code: 'native_checkpoint_parent_invalid' });
  expect(checkoutGit(f, ['rev-parse', `refs/openchamber/spaces/${SPACE_ID}/result`]).trim()).toBe(ordinary.result);
  expect(checkoutGit(f, ['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${SPACE_ID}/checkpoints/`])).toBe('');
});

it.each([
  { change: 'source', code: 'agent_source_mismatch' },
  { change: 'path', code: 'agent_source_mismatch' },
  { change: 'repository', code: 'agent_source_mismatch' },
  { change: 'record', code: 'agent_source_mismatch' },
  { change: 'sidecar', code: 'agent_snapshot_missing' },
  { change: 'start', code: 'agent_snapshot_changed' },
  { change: 'registration', code: 'agent_source_mismatch' },
  { change: 'remote', code: 'native_checkpoint_unavailable' },
])('refuses a changed $change association before a Space snapshot', async ({ change, code }) => {
  const f = await nativeCorrectionFixture();
  const capture = { ...captureFor(f), parent: f.baseSha };
  switch (change) {
    case 'source': capture.source = { ...capture.source, sessionId: 'ses_other' }; break;
    case 'path': capture.spacePath += '-other'; break;
    case 'repository': capture.sourceDirectory = f.directory; break;
    case 'record': f.spaceRecords.remove(SPACE_ID); break;
    case 'sidecar': fs.renameSync(path.join(f.dataDir, 'space-transfer', `${SPACE_ID}.json`),
      path.join(f.dataDir, 'space-transfer', `${SPACE_ID}.retained`)); break;
    case 'start': checkoutGit(f, ['update-ref', `refs/openchamber/spaces/${SPACE_ID}/start`, f.primaryState().head.trim()]); break;
    case 'registration': f.state.projects = []; break;
    case 'remote': Object.assign(f.place, { machine: 'controlled-other-machine' }); break;
    default: throw new Error(`Unknown association case ${change}`);
  }

  await expect(f.journey.snapshotNativeCheckpoint(capture)).rejects.toMatchObject({ code });
  expect(f.insideGit(['for-each-ref', '--format=%(refname)', 'refs/openchamber/result'])).toBe('');
});

it('pins a distinct checkpoint even when the Space tree equals its start', async () => {
  const f = await nativeCorrectionFixture();
  const result = await f.journey.snapshotNativeCheckpoint({ ...captureFor(f), parent: f.baseSha });

  expect(result.result).not.toBe(f.baseSha);
  expect(checkoutGit(f, ['show', '-s', '--format=%P', result.result]).trim()).toBe(f.baseSha);
  expect(checkoutGit(f, ['diff', f.baseSha, result.result])).toBe('');
  expect(f.insideGit(['rev-parse', 'HEAD']).trim()).toBe(f.baseSha);
});

it('keeps the checkpoint exclusive without disrupting fresh access verification', async () => {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const f = await nativeCorrectionFixture('pr', (options) => createSpaceJourney({ ...options, codeOut: {
    ...options.codeOut, snapshotNativeCheckpoint: async (request) => {
      entered.resolve();
      await released.promise;
      return options.codeOut.snapshotNativeCheckpoint(request);
    },
  } }));
  const capture = { ...captureFor(f), parent: f.baseSha };
  const pending = f.journey.snapshotNativeCheckpoint(capture);
  await entered.promise;
  let result;
  try {
    expect((await f.journey.listSpaces({ access: true }))[0]).toMatchObject({ state: 'running', access: 'granted' });
    await expect(f.journey.stopSpace(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.previewApply(SPACE_ID)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.exportNativeResult(capture)).rejects.toMatchObject({ code: 'space_busy' });
    await expect(f.journey.snapshotNativeCheckpoint(capture)).rejects.toMatchObject({ code: 'space_busy' });
    capture.parent = 'HEAD';
    capture.source = { ...capture.source, sessionId: 'ses_changed_after_capture' };
  } finally {
    released.resolve();
    result = await pending;
  }
  expect(result.parent).toBe(f.baseSha);
});

it('fails closed when the separated checkpoint peer is unavailable', async () => {
  const f = await nativeCorrectionFixture();
  let contacted = false;
  const codeOut = createCodeOut({ git: null, place: null, dataDir: f.dataDir, upstream: { request: async () => {
    contacted = true;
    throw Object.assign(new Error('The separated peer is unavailable'), { code: 'agent_unreachable' });
  } } });

  await expect(codeOut.snapshotNativeCheckpoint({ repository: f.checkout.directory, spaceId: SPACE_ID,
    spacePath: captureFor(f).spacePath, source: captureFor(f).source, parent: f.baseSha }))
    .rejects.toMatchObject({ code: 'agent_unreachable' });
  expect(contacted).toBe(true);
});
