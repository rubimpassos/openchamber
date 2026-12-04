import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers, ID, transferFixture } from '../agent-server/space-transfer.fixture.js';
import { createSpaceCodeTransfer } from './host-code-transfer.js';
import { captureJourneyTransferSource } from './journey-transfer-source.js';
import { createSpaceRecords } from './space-records.js';

afterEach(cleanupTransfers);

const localOptions = (fixture) => ({
  git: fixture.host.git, place: fixture.local.place, dataDir: fixture.dataDir,
  environment: fixture.host.environment, resolveNativeTransferSource: fixture.resolveNativeTransferSource,
});

it('copies the guarded native base locally, resumes its recorded source and exports an associated result without changing primary files', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  fs.writeFileSync(path.join(f.repo, 'native-only'), 'native base content\n');
  f.g(['add', 'native-only']);
  f.g(['commit', '--no-gpg-sign', '-m', 'Native local transfer base']);
  const nativeBase = f.g(['rev-parse', 'HEAD']).trim();
  const primary = f.projectDirectory;
  fs.writeFileSync(path.join(primary, 'old.js'), 'staged primary work\n');
  f.host.sh(primary, ['add', 'old.js']);
  fs.writeFileSync(path.join(primary, 'old.js'), 'unstaged primary work\n');
  fs.writeFileSync(path.join(primary, 'primary-only'), 'retained primary work\n');
  const index = fs.readFileSync(path.join(primary, '.git/index'));
  const status = f.host.sh(primary, ['status', '--porcelain=v1', '-z']);
  const owner = createSpaceCodeTransfer(localOptions(f));
  const captured = await captureJourneyTransferSource({
    source: f.source, sourceDirectory: f.repo, projectDirectory: primary, codeIn: owner.codeIn,
  });
  const records = createSpaceRecords({ dataDir: f.dataDir });
  records.write(ID, { repository: f.repo, source: captured.source, network: { mode: 'open', domains: [] } });

  const arrived = await owner.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const inside = f.local.local(arrived.spacePath);
  expect(arrived.base).toBe(nativeBase);
  expect(arrived.start).toBe(nativeBase);
  expect(nativeBase).not.toBe(f.production.base);
  expect(fs.readFileSync(path.join(inside, 'native-only'), 'utf8')).toBe('native base content\n');
  expect(fs.readFileSync(path.join(inside, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
  expect(fs.existsSync(path.join(inside, 'primary-only'))).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(f.dataDir, 'space-transfer', `${ID}.json`))).source).toEqual(f.source);
  records.update(ID, { spacePath: arrived.spacePath, base: arrived.base });
  const restarted = createSpaceCodeTransfer(localOptions(f));
  const retained = { repository: f.repo, spaceId: ID };
  expect(await restarted.codeIn.sendHistory({ ...retained, spacePath: arrived.spacePath, base: arrived.base })).toEqual({ status: 'sent' });
  fs.writeFileSync(path.join(inside, 'local-result'), 'local native result\n');
  const result = await restarted.codeOut.bringCodeOut({ ...retained, spacePath: arrived.spacePath });
  expect(result.association).toEqual({ spaceId: ID, source: f.source });
  expect(f.g(['show', `${result.result}:local-result`])).toBe('local native result\n');
  expect(await restarted.codeOut.describeApplyState(retained)).toMatchObject({ changesRoute: 'open', newPaths: 1 });
  expect(f.g(['rev-parse', 'HEAD']).trim()).toBe(nativeBase);
  expect(fs.existsSync(path.join(f.repo, 'local-result'))).toBe(false);
  await restarted.codeIn.removeSpaceRefs(retained);
  expect(await restarted.codeIn.removeSpaceRefs(retained)).toEqual([]);

  expect(f.host.sh(primary, ['status', '--porcelain=v1', '-z'])).toBe(status);
  expect(fs.readFileSync(path.join(primary, '.git/index'))).toEqual(index);
  expect(fs.readFileSync(path.join(primary, 'old.js'), 'utf8')).toBe('unstaged primary work\n');
  expect(fs.readFileSync(path.join(primary, 'primary-only'), 'utf8')).toBe('retained primary work\n');
  expect(f.host.sh(primary, ['rev-parse', 'HEAD']).trim()).toBe(f.production.base);
  expect(f.production.state.requests).toEqual([]);
  expect(f.executed).toEqual([]);
});

it('refuses native local transfer before allocation or Git access when the trusted resolver is absent', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const owner = createSpaceCodeTransfer({ ...localOptions(f), resolveNativeTransferSource: undefined });

  await expect(captureJourneyTransferSource({ source: f.source, sourceDirectory: f.repo,
    projectDirectory: f.projectDirectory, codeIn: owner.codeIn })).rejects.toMatchObject({ code: 'agent_source_unavailable' });
  await expect(owner.codeIn.bringCodeIn(f.input)).rejects.toMatchObject({ code: 'agent_source_unavailable' });
  await expect(owner.codeOut.bringCodeOut({ ...f.input, spacePath: `/spaces/${ID}/repository` }))
    .rejects.toMatchObject({ code: 'agent_source_unavailable' });

  expect(f.g(['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${ID}/`])).toBe('');
});

it('requires the recorded native source and placement on later local accesses', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const owner = createSpaceCodeTransfer(localOptions(f));
  const arrived = await owner.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const retained = { repository: f.repo, spaceId: ID };
  const file = path.join(f.dataDir, 'space-transfer', `${ID}.json`);
  fs.renameSync(file, `${file}.retained`);

  await expect(owner.codeOut.bringCodeOut({ ...f.input, spacePath: arrived.spacePath }))
    .rejects.toMatchObject({ code: 'agent_snapshot_missing' });
  fs.renameSync(`${file}.retained`, file);
  await expect(owner.codeOut.describeApplyState({ repository: f.projectDirectory, spaceId: ID }))
    .rejects.toMatchObject({ code: 'agent_source_mismatch' });
  const unavailable = createSpaceCodeTransfer({ ...localOptions(f), resolveNativeTransferSource: undefined });
  await expect(unavailable.codeOut.describeApplyState(retained)).rejects.toMatchObject({ code: 'agent_source_unavailable' });

  await owner.codeIn.removeSpaceRefs(retained);
});

it('cleans the native snapshot after an ordinary local receiver failure', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  f.local.setBehaviour('refuse');
  const owner = createSpaceCodeTransfer(localOptions(f));

  await expect(owner.codeIn.bringCodeIn({ ...f.input, mode: 'clean' })).rejects.toMatchObject({ code: 'code_transfer_failed' });

  expect(fs.existsSync(path.join(f.dataDir, 'space-transfer', `${ID}.json`))).toBe(false);
  expect(f.g(['for-each-ref', '--format=%(refname)', `refs/openchamber/spaces/${ID}/`])).toBe('');
});
