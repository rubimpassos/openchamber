import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTransfers, ID, transferFixture } from './space-transfer.fixture.js';
import { createCodeIn } from '../spaces/code-in.js';
import { createCodeOut } from '../spaces/code-out.js';
import { createSpaceRecords } from '../spaces/space-records.js';
import { captureJourneyTransferSource } from '../spaces/journey-transfer-source.js';
import { readBoundedBody } from './agent-upstream.js';

afterEach(cleanupTransfers);

it('transfers the native owned base and result while retaining preexisting primary content', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const primary = f.projectDirectory;
  fs.writeFileSync(path.join(f.repo, 'native-only'), 'owned checkout content\n');
  f.g(['add', 'native-only']);
  f.g(['commit', '--no-gpg-sign', '-m', 'Native local base']);
  const nativeBase = f.g(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(primary, 'old.js'), 'staged primary content\n');
  f.host.sh(primary, ['add', 'old.js']);
  fs.writeFileSync(path.join(primary, 'old.js'), 'unstaged primary content\n');
  fs.writeFileSync(path.join(primary, 'primary-only'), 'untracked primary content\n');
  const index = fs.readFileSync(path.join(primary, '.git/index'));
  const status = f.host.sh(primary, ['status', '--porcelain=v1', '-z']);

  const captured = await captureJourneyTransferSource({ source: f.source, sourceDirectory: f.repo,
    projectDirectory: primary, codeIn: f.codeIn });
  createSpaceRecords({ dataDir: f.dependencies.dataDir }).write(ID, {
    repository: f.repo, source: captured.source, network: { mode: 'open', domains: [] },
  });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const inside = f.local.local(arrived.spacePath);
  expect(arrived.base).toBe(nativeBase);
  expect(arrived.start).toBe(nativeBase);
  expect(nativeBase).not.toBe(f.production.base);
  expect(fs.readFileSync(path.join(inside, 'old.js'), 'utf8')).toBe('export const value = 1;\n');
  expect(fs.readFileSync(path.join(inside, 'native-only'), 'utf8')).toBe('owned checkout content\n');
  expect(fs.existsSync(path.join(inside, 'primary-only'))).toBe(false);
  const restartedIn = createCodeIn(f.dependencies);
  const retained = { repository: f.repo, spaceId: ID };
  expect(await restartedIn.sendHistory({ ...retained, spacePath: arrived.spacePath, base: arrived.base })).toEqual({ status: 'sent' });
  fs.writeFileSync(path.join(inside, 'native-result'), 'native result\n');
  const result = await createCodeOut(f.dependencies).bringCodeOut({ ...retained, spacePath: arrived.spacePath });
  expect(result.association).toEqual({ spaceId: ID, source: f.source });
  expect(f.g(['show', `${result.result}:native-result`])).toBe('native result\n');
  expect(f.g(['rev-parse', 'HEAD']).trim()).toBe(nativeBase);
  expect(fs.existsSync(path.join(f.repo, 'native-result'))).toBe(false);
  await restartedIn.removeSpaceRefs(retained);
  expect(await restartedIn.removeSpaceRefs(retained)).toEqual([]);

  expect(f.host.sh(primary, ['status', '--porcelain=v1', '-z'])).toBe(status);
  expect(fs.readFileSync(path.join(primary, '.git/index'))).toEqual(index);
  expect(fs.readFileSync(path.join(primary, 'old.js'), 'utf8')).toBe('unstaged primary content\n');
  expect(fs.readFileSync(path.join(primary, 'primary-only'), 'utf8')).toBe('untracked primary content\n');
  expect(f.host.sh(primary, ['rev-parse', 'HEAD']).trim()).toBe(f.production.base);
  expect(f.production.state.requests).toEqual([]);
});

it('refuses native sources unless the receiver has its private resolver', async () => {
  const f = await transferFixture({ nativeCheckout: true, nativeSourceResolver: false });

  await expect(f.codeIn.bringCodeIn(f.input)).rejects.toMatchObject({ code: 'agent_source_unavailable' });

  expect(f.g(['for-each-ref', '--format=%(refname)', 'refs/openchamber/spaces/'])).toBe('');
  expect(f.executed).toEqual([]);
});

it('resolves only the registered project and exact native owner without a legacy lookup', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  // A real legacy checkout exists with the same ID as the native session.
  f.production.item.id = f.nativeRequest.owner.sessionId;
  const legacy = await f.production.makeWorktrees().create({
    ...f.production.request, key: `${f.production.item.id}:worktree`,
  });
  expect(legacy.directory).not.toBe(f.repo);
  expect(await f.resolveNativeTransferSource(f.source)).toBe(f.repo);

  for (const patch of [{ botId: 'another-bot' }, { sessionId: 'missing-session' }, { projectId: 'another-project' }]) {
    await expect(f.resolveNativeTransferSource({ ...f.source, ...patch })).rejects.toMatchObject({ code: 'BOT_WORKTREE_OWNERSHIP' });
  }
  await expect(f.resolveNativeTransferSource({ ...f.source, projectDirectory: f.repo }))
    .rejects.toMatchObject({ code: 'agent_project_unregistered' });
  for (const source of [undefined, { kind: 'project', directory: f.projectDirectory },
    { kind: 'bot-checkout', projectDirectory: f.projectDirectory, projectId: f.source.projectId,
      botId: f.source.botId, itemId: f.source.sessionId, checkoutKey: `${f.source.sessionId}:worktree` },
    { ...f.source, directory: f.repo }, { ...f.source, itemId: f.source.sessionId }]) {
    await expect(f.resolveNativeTransferSource(source)).rejects.toThrow();
  }
  expect(f.g(['for-each-ref', '--format=%(refname)', 'refs/openchamber/spaces/'])).toBe('');
});

it('keeps a native snapshot bound to its source and refuses missing or mismatched replay metadata', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const arrived = await f.codeIn.bringCodeIn({ ...f.input, mode: 'clean' });
  const file = path.join(f.dataDir, 'space-transfer', `${ID}.json`);
  const original = fs.readFileSync(file, 'utf8');
  const metadata = JSON.parse(original);
  const replies = async () => {
    const response = await f.upstream.request({ path: f.route('snapshot', { base: arrived.base }) });
    return { status: response.statusCode, body: JSON.parse(await readBoundedBody(response, 16384)) };
  };

  for (const source of [undefined, { ...f.source, sessionId: 'another-session' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...metadata, source }));
    expect(await replies()).toMatchObject({ status: 400, body: { code: 'agent_source_mismatch' } });
  }
  fs.rmSync(file);
  expect(await replies()).toMatchObject({ status: 400, body: { code: 'agent_snapshot_missing' } });
  const cleanup = await f.upstream.request({ method: 'DELETE', path: f.route('refs') });
  expect(JSON.parse(await readBoundedBody(cleanup, 16384)).code).toBe('agent_snapshot_missing');
  fs.writeFileSync(file, original);

  const retained = createSpaceRecords({ dataDir: f.dependencies.dataDir });
  retained.write(ID, { repository: f.repo, source: f.source, network: { mode: 'open', domains: [] } });
  await expect(f.codeOut.describeApplyState({ repository: f.projectDirectory, spaceId: ID }))
    .rejects.toMatchObject({ code: 'agent_source_mismatch' });
  const omittedSource = new URL(f.route('snapshot'), 'http://fixture');
  omittedSource.searchParams.delete('source');
  const omitted = await f.upstream.request({ path: `${omittedSource.pathname}${omittedSource.search}` });
  expect(JSON.parse(await readBoundedBody(omitted, 16384)).code).toBe('agent_project_mismatch');
  await f.codeIn.removeSpaceRefs(f.input);
});

it('refuses a native transfer paired with a different checkout directory and cleans its snapshot', async () => {
  const f = await transferFixture({ nativeCheckout: true });

  await expect(f.codeIn.bringCodeIn({ ...f.input, repository: f.projectDirectory, mode: 'clean' }))
    .rejects.toMatchObject({ code: 'agent_source_mismatch' });

  expect(fs.existsSync(path.join(f.dataDir, 'space-transfer', `${ID}.json`))).toBe(false);
  expect(f.g(['for-each-ref', '--format=%(refname)', 'refs/openchamber/spaces/'])).toBe('');
  expect(f.executed).toEqual([]);
});

it('refuses native journey creation without the private checkout placement and agent adapter', async () => {
  const f = await transferFixture({ nativeCheckout: true });
  const localCodeIn = createCodeIn({ git: f.host.git, place: f.local.place });

  for (const [sourceDirectory, codeIn] of [[undefined, f.codeIn], [f.projectDirectory, f.codeIn], [f.repo, localCodeIn]]) {
    await expect(captureJourneyTransferSource({ source: f.source, sourceDirectory, projectDirectory: f.projectDirectory, codeIn }))
      .rejects.toMatchObject({ code: 'agent_source_unavailable' });
  }

  expect(f.g(['for-each-ref', '--format=%(refname)', 'refs/openchamber/spaces/'])).toBe('');
});
