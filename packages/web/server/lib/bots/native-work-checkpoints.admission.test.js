import fs from 'node:fs';
import path from 'node:path';
import fsPromises from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { createNativeWorkCorrection } from './native-work-correction.js';
import { cleanupNativeCorrections, mutationModule, SPACE_ID } from './native-work-correction.test-support.js';
import { checkpointFixture, fixed, regression } from './native-work-checkpoints.test-support.js';

afterEach(async () => { vi.restoreAllMocks(); await cleanupNativeCorrections(); removeTestHosts(); });

it('uses the existing locked work correction admission for the exact root and current access', async () => {
  const f = await checkpointFixture();
  const owner = createNativeWorkCorrection({ dataDir: f.dataDir, checkouts: f.checkouts,
    admission: { readSettings: f.admission.readSettings, withCurrent: f.work.withCorrectionAdmission },
    exportResult: f.journey.exportNativeResult, exportCheckpoint: f.exportCheckpoint });
  f.write('value.test.js', regression);
  const first = await owner.checkpoint(f.sessionId, 'regression');
  f.state.bot.projects.project = 'read';

  await expect(owner.checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  f.state.bot.projects.project = 'merge';

  expect(await owner.checkpoint(f.sessionId, 'regression')).toEqual(first);
  expect(f.checkpointState.requests).toHaveLength(1);
});

it.each(['read', 'disabled', 'auxiliary', 'source', 'unregistered'])('refuses %s checkpoint admission before export', async (change) => {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  switch (change) {
    case 'read': f.state.bot.projects.project = 'read'; break;
    case 'disabled': f.state.bot.enabled = false; break;
    case 'auxiliary': f.state.projectWork = (work) => ({ ...work, role: 'auxiliary' }); break;
    case 'source': f.state.placement = { ...f.state.placement, sourceDirectory: f.directory }; break;
    case 'unregistered': f.state.projects = []; break;
    default: throw new Error(`Unknown admission ${change}`);
  }
  const codes = { read: 'BOT_PROJECT_ACCESS_REQUIRED', disabled: 'BOT_PROJECT_ACCESS_REQUIRED',
    auxiliary: 'BOT_WORK_SCOPE_MISMATCH', source: 'BOT_WORK_SCOPE_MISMATCH', unregistered: 'agent_project_unregistered' };

  await expect(f.build().checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: codes[change] });

  expect(f.checkpointState.requests).toHaveLength(0);
});

it.each(['access', 'capture', 'metadata', 'promotion', 'receipt'])('refuses changed %s after checkpoint export and cannot resnapshot it', async (change) => {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  const placement = f.state.placement;
  f.checkpointState.after = async (result) => {
    switch (change) {
      case 'access': f.state.bot.projects.project = 'read'; break;
      case 'capture': f.state.placement = { ...f.state.placement, capture: { ...f.state.placement.capture, directory: '/spaces/changed' } }; break;
      case 'metadata': {
        const file = path.join(f.dataDir, 'space-transfer', `${SPACE_ID}.json`);
        const metadata = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...metadata, source: { ...metadata.source, sessionId: 'ses_other' } }));
        break;
      }
      case 'promotion': f.host.sh(f.checkout.directory, ['update-ref', `refs/openchamber/spaces/${SPACE_ID}/result`, f.baseSha]); break;
      case 'receipt': return { ...result, association: { ...result.association, spaceId: 'ff'.repeat(6) } };
      default: throw new Error(`Unknown checkpoint change ${change}`);
    }
    return result;
  };
  const codes = { access: 'BOT_PROJECT_ACCESS_REQUIRED', capture: 'BOT_WORK_SCOPE_MISMATCH', metadata: 'agent_source_mismatch',
    promotion: 'BOT_ISOLATED_RESULT_NOT_PROMOTED', receipt: 'BOT_WORK_SCOPE_MISMATCH' };

  await expect(f.build().checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: codes[change] });
  f.state.bot.projects.project = 'pr';
  f.state.placement = placement;
  await expect(f.build().checkpoint(f.sessionId, 'regression'))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });

  expect(f.checkpointState.requests).toHaveLength(1);
  expect(f.readRecord().state).toBe('regression-exporting');
});

async function assertWrongParent(f, owner) {
  f.write('value.test.js', regression);
  await owner.checkpoint(f.sessionId, 'regression');
  f.write('value.js', fixed);
  f.checkpointState.parent = () => f.baseSha;

  await expect(owner.checkpoint(f.sessionId, 'fix')).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_ORDER' });
}

async function assertRevokedAfterIntent(f, owner) {
  f.write('value.test.js', regression);
  const rename = fsPromises.rename.bind(fsPromises);
  const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
    const revoke = String(to).includes('/native-work-correction/')
      && JSON.parse(fs.readFileSync(from, 'utf8')).state === 'regression-exporting';
    await rename(from, to);
    if (revoke) f.state.bot.projects.project = 'read';
  });
  try {
    await expect(owner.checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
    expect(f.checkpointState.requests).toHaveLength(0);
  } finally { spy.mockRestore(); }
}

it('refuses a fix exported as a sibling of the regression even when both contain the same tests', async () => {
  const f = await checkpointFixture();
  await assertWrongParent(f, f.build());
});

it('rechecks current access after durable intent before starting the checkpoint port', async () => {
  const f = await checkpointFixture();
  await assertRevokedAfterIntent(f, f.build());
});

it.each([
  { name: 'explicit parent', module: './native-work-correction-backend.ts',
    from: '!== `${resultSha} ${parentSha}`', to: "=== 'removed parent protection'" },
  { name: 'shared regression policy', module: './native-work-correction-backend.ts',
    from: 'if (!(await readRegressionFiles(capture.sourceDirectory, { testSha: regressionSha, fixSha: resultSha, parentSha: startSha })).length)',
    to: 'if (false)' },
  { name: 'durable intent',
    from: "record = await records.write(key, { version: 2, capture, startSha, state: 'regression-exporting' });",
    to: "record = { version: 2, capture, startSha, state: 'regression-exporting' };" },
  { name: 'dispatch admission',
    from: 'const exportPhase = async (parentSha: string) => {\n        await assertCurrent(capture);',
    to: 'const exportPhase = async (parentSha: string) => {' },
])('the $name protection discriminates in a disposable owner copy', async (mutation) => {
  const changed = await checkpointFixture();
  const module = await mutationModule(changed.host.root, mutation);
  const mutant = module.createNativeWorkCorrection ?? (({ admission, checkouts, ...options }) => createNativeWorkCorrection({
    ...options, backend: module.createLocalNativeWorkCorrectionBackend({ dataDir: options.dataDir, admission, checkouts }),
  }));
  const probe = async (f, owner) => {
    switch (mutation.name) {
      case 'explicit parent': return assertWrongParent(f, owner);
      case 'dispatch admission': return assertRevokedAfterIntent(f, owner);
      case 'shared regression policy':
        f.write('value.js', fixed);
        f.write('value.test.js', regression);
        return expect(owner.checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: 'BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID' });
      case 'durable intent':
        f.write('value.test.js', regression);
        f.checkpointState.after = async () => { throw new Error('Calculator snapshot reply lost'); };
        await expect(owner.checkpoint(f.sessionId, 'regression')).rejects.toThrow('Calculator snapshot reply lost');
        return expect(owner.checkpoint(f.sessionId, 'regression')).rejects.toMatchObject({ code: 'BOT_NATIVE_CORRECTION_EXPORT_UNSETTLED' });
      default: throw new Error(`Unknown mutation ${mutation.name}`);
    }
  };

  await expect(probe(changed, changed.build(mutant))).rejects.toMatchObject({ name: 'AssertionError' });
  const keeper = await checkpointFixture();
  await probe(keeper, keeper.build());
});
