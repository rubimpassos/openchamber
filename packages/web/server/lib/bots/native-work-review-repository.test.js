import { afterEach, expect, it } from 'vitest';
import { removeTestHosts } from '../spaces/code-in-bait.js';
import { cleanupNativeCorrections } from './native-work-correction.test-support.js';
import { binary, calculator, reviewRepositoryFixture } from './native-work-review-repository.test-support.js';

afterEach(async () => { await cleanupNativeCorrections(); removeTestHosts(); });

it('reads the sealed calculator, unchanged constant, binary and link data after later unexported producer edits', async () => {
  const f = await reviewRepositoryFixture();
  f.write('value.js', 'export const value = 99;\n');
  f.write('constant.js', 'export const operand = 99;\n');
  f.write('later-untracked.js', 'export const value = 999;\n');
  const before = f.effects();

  const view = await f.build().capture(f.request);

  expect(view.entries.map((entry) => entry.path)).toEqual(['bytes.bin', 'constant-link', 'constant.js', 'value.js', 'value.test.js']);
  expect(view.entries.find((entry) => entry.path === 'constant-link')?.mode).toBe('120000');
  expect(view.scope).toMatchObject({ sourceId: 'local-sealed-calculator', resultSha: f.fix.resultSha });
  expect(view.treeSha).toBe(f.host.sh(f.checkout.directory, ['rev-parse', `${f.fix.resultSha}^{tree}`]).trim());
  expect((await view.readBlob('constant.js')).toString()).toBe('export const operand = 3;\n');
  expect((await view.readBlob('value.js')).toString()).toBe(calculator);
  expect(await view.readBlob('bytes.bin')).toEqual(binary);
  expect((await view.readBlob('constant-link')).toString()).toBe('constant.js');
  const bytes = await view.readBlob('bytes.bin');
  bytes.fill(42);
  expect(await view.readBlob('bytes.bin')).toEqual(binary);
  expect(Object.isFrozen(view.entries)).toBe(true);
  expect(view.entries.every(Object.isFrozen)).toBe(true);
  expect(f.effects()).toEqual(before);
});

it.each(['later-untracked.js', '../constant.js', '.git/config', 'constant-link/child', 'HEAD:constant.js', 'a'.repeat(40)])(
  'refuses a nonmember selector %s without reading another file or object', async (name) => {
    const f = await reviewRepositoryFixture();
    const view = await f.build().capture(f.request);
    f.write('later-untracked.js', 'export const value = 999;\n');
    const before = f.effects();

    await expect(view.readBlob(name)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_REPOSITORY_PATH_REQUIRED' });

    expect(f.effects()).toEqual(before);
  },
);

it.each([
  { name: 'entry count', limits: { entries: 4 } },
  { name: 'manifest bytes', limits: { manifestBytes: 80 } },
  { name: 'one blob', limits: { blobBytes: 8 } },
  { name: 'whole tree bytes', limits: { totalBytes: 100 } },
])('refuses an oversized $name before returning a partial repository', async ({ limits }) => {
  const f = await reviewRepositoryFixture(limits);
  const before = f.effects();

  await expect(f.build().capture(f.request)).rejects.toMatchObject({ code: 'BOT_NATIVE_REVIEW_REPOSITORY_TOO_LARGE' });

  expect(f.effects()).toEqual(before);
});

it.each(['capture', 'blob', 'after-read'])('requires the current exact read grant at %s', async (phase) => {
  const f = await reviewRepositoryFixture();
  const owner = f.build();
  const view = phase === 'capture' ? null : await owner.capture(f.request);
  const before = f.effects();
  if (phase === 'after-read') f.state.revokeAt = f.state.checks + 2;
  else f.state.granted = false;

  await expect(view ? view.readBlob('value.js') : owner.capture(f.request)).rejects.toMatchObject({ code: 'READ_GRANT_REQUIRED' });

  expect(f.effects()).toEqual(before);
});

it.each(['capture', 'blob'])('refuses a read grant revoked during the final sealed-source check for %s', async (phase) => {
  const f = await reviewRepositoryFixture();
  let reads = 0;
  const revokeAt = phase === 'capture' ? 2 : 4;
  const candidateSource = { ...f.candidateSource, read: async (request) => {
    const candidate = await f.candidateSource.read(request);
    if (++reads === revokeAt) f.state.granted = false;
    return candidate;
  } };
  const owner = f.build({ candidateSource });
  const view = phase === 'capture' ? null : await owner.capture(f.request);
  const before = f.effects();

  await expect(view ? view.readBlob('value.js') : owner.capture(f.request)).rejects.toMatchObject({ code: 'READ_GRANT_REQUIRED' });

  expect(f.effects()).toEqual(before);
});

it('refuses a different sealed result instead of selecting an arbitrary present commit', async () => {
  const f = await reviewRepositoryFixture();
  const before = f.effects();

  await expect(f.build().capture({ ...f.request, resultSha: f.test.resultSha }))
    .rejects.toMatchObject({ code: 'BOT_NATIVE_SEALED_CANDIDATE_CHANGED' });

  expect(f.effects()).toEqual(before);
});

it('refuses loss of the registered source after capturing its tree', async () => {
  const f = await reviewRepositoryFixture();
  const view = await f.build().capture(f.request);
  f.sourceState.projects = [];
  const before = f.effects();

  await expect(view.readBlob('value.js')).rejects.toMatchObject({ code: 'agent_project_unregistered' });

  expect(f.effects()).toEqual(before);
});

it('checks project registration again after its read callback', async () => {
  const f = await reviewRepositoryFixture();
  const before = f.effects();

  await expect(f.checkouts.withRead(f.checkoutRequest,
    { readSettings: f.admission.readSettings, assertCurrent: async () => {} }, async () => {
    f.sourceState.projects = [];
    return 'A completed read is not an admission';
  })).rejects.toMatchObject({ code: 'agent_project_unregistered' });

  expect(f.effects()).toEqual(before);
});
