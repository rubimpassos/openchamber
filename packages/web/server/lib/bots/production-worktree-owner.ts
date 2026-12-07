import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { getWorktrees } from '../git/service.js';
import { resolveRepositoryIdentity } from '../source-control/repository-identity.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { botMigrationPathSchema, sameBotMigrationPath } from '../spaces/transfer-bundle.js';
import { requiredFailureProperty } from '../spaces/failure.js';
import { botGit, createBotCheckoutGit, isLocalBotCheckout, localBotCheckoutBase, localRepositoryId } from './production-git.js';
import { adoptionOf, fail, nativeCheckoutOwnerKeySchema, nativeCheckoutRecordSchema, ownerSchema, publicationOwner, reservationsSchema } from './production-worktree-contracts.js';
import type { CheckoutLocation, CheckoutOwner, CheckoutIdentityRequest, MigrationRequest, NativeCheckoutBinding, NativeCheckoutOwner,
  NativeCheckoutInspectionAdmission, NativeCheckoutRecord, NativeCheckoutRequest, Reservation, Reservations } from './production-worktree-contracts.js';
import { clean, createNativeCheckoutAdoption } from './production-worktree-adoption.js';
import { createNativeCheckoutPublication } from './production-worktree-publication.js';
import { readCheckoutSnapshot } from './production-worktree-snapshot.js';
import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { createNativeCheckoutRead } from './production-worktree-read.js';
import { createNativeCheckpointEvidenceRead } from './production-worktree-checkpoint-read.js';
export { clean } from './production-worktree-adoption.js';
export { publicationOwner, reservedFor } from './production-worktree-contracts.js';

export const statId = (stat: Stats) => `${stat.dev}:${stat.ino}`;
export const repositoryIdOf = async (directory: string) => {
  const identity = await resolveRepositoryIdentity(directory);
  return identity.supported ? identity.repositoryId : undefined;
};
const repositoryId = async (directory: string, record: Pick<CheckoutOwner, 'projectId' | 'identityId'>) => await repositoryIdOf(directory)
  ?? (isLocalBotCheckout(record) ? localRepositoryId(record.projectId) : undefined);
export const exists = async (name: string) => {
  try { await fs.lstat(name); return true; } catch (error) { if (requiredFailureProperty(error, 'code') === 'ENOENT') return false; throw error; }
};
const saveJson = async (file: string, value: CheckoutOwner | Reservations | NativeCheckoutRecord) => {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
};
type CheckoutFilesystem = Pick<CheckoutOwner, 'projectId' | 'repositoryId' | 'identityId' | 'directory'
  | 'directoryIdentity' | 'gitDirectory' | 'gitIdentity' | 'branch'>;
const verifyCheckoutDirectory = async (projectPath: string, record: CheckoutFilesystem, adoptedSha?: string) => {
  const stat = await fs.lstat(record.directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || statId(stat) !== record.directoryIdentity
    || await fs.realpath(record.directory) !== record.directory) fail('BOT_WORKTREE_OWNERSHIP');
  const gitDirectory = (await botGit(record.directory, ['rev-parse', '--absolute-git-dir'])).trim();
  const head = (await botGit(record.directory, ['rev-parse', '--symbolic-full-name', 'HEAD'])).trim();
  const detachedAdoption = adoptedSha !== undefined && head === 'HEAD'
    && (await botGit(record.directory, ['rev-parse', 'HEAD'])).trim() === adoptedSha;
  if (gitDirectory !== record.gitDirectory || statId(await fs.stat(gitDirectory)) !== record.gitIdentity
    || await repositoryId(record.directory, record) !== record.repositoryId
    || head !== `refs/heads/${record.branch}` && !detachedAdoption) fail('BOT_WORKTREE_OWNERSHIP');
  const topology = await getWorktrees(projectPath);
  if (!topology.some((entry) => path.resolve(entry.path) === record.directory && (entry.branch === record.branch || detachedAdoption && !entry.branch))
    || topology.some((entry) => entry.branch === record.branch && path.resolve(entry.path) !== record.directory)) fail('BOT_WORKTREE_OWNERSHIP');
};

export function createCheckoutOwner(dataDir: string) {
  const root = path.join(dataDir, 'bot-worktrees');
  const location = ({ project, item }: CheckoutLocation) => {
    const key = createHash('sha256').update(`${project.id}\0${item.id}`).digest('hex');
    return { file: path.join(root, `${key}.json`), directory: path.join(root, key) };
  };
  const read = async (request: CheckoutLocation): Promise<CheckoutOwner | null> => {
    try { return ownerSchema.parse(JSON.parse(await fs.readFile(location(request).file, 'utf8'))); }
    catch (error) { if (requiredFailureProperty(error, 'code') === 'ENOENT') return null; throw error; }
  };
  const requireRecord = async (request: CheckoutLocation) => {
    const record = await read(request);
    if (!record) fail('BOT_WORKTREE_OWNERSHIP');
    return record;
  };
  const save = (request: CheckoutLocation, record: CheckoutOwner) => saveJson(location(request).file, ownerSchema.parse(record));
  const locked = async <Result>(request: CheckoutLocation, operation: () => Promise<Result>): Promise<Result> => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return withSourceControlFileLock(`${location(request).file}.lock`, operation, { waitMs: 10_000 });
  };
  const reservationsFile = (repositoryId: string) => path.join(root, `${createHash('sha256').update(repositoryId).digest('hex')}.publications.json`);
  const repositoryLocked = async <Result>(repositoryId: string, operation: () => Promise<Result>): Promise<Result> => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return withSourceControlFileLock(`${reservationsFile(repositoryId)}.lock`, operation, { waitMs: 10_000 });
  };
  const readReservations = async (repositoryId: string): Promise<Reservations> => {
    let registry;
    try { registry = reservationsSchema.parse(JSON.parse(await fs.readFile(reservationsFile(repositoryId), 'utf8'))); }
    catch (error) {
      if (requiredFailureProperty(error, 'code') === 'ENOENT') return { version: 1, repositoryId, reservations: [] };
      throw error;
    }
    if (registry.repositoryId !== repositoryId) fail('BOT_PUBLICATION_OWNERSHIP');
    return registry;
  };
  const validateDirectory = (request: MigrationRequest, record: CheckoutOwner) => {
    if (request.trustedMigrationPath !== undefined) {
      const captured = botMigrationPathSchema.safeParse(request.trustedMigrationPath);
      if (!captured.success) fail('BOT_MIGRATION_PATH_AUTHORITY_MISMATCH');
      const expected = botMigrationPathSchema.safeParse(Object.fromEntries(Object.entries(record).filter(([key]) => Object.hasOwn(captured.data, key))));
      if (!expected.success || !sameBotMigrationPath(captured.data, expected.data)) fail('BOT_MIGRATION_PATH_AUTHORITY_MISMATCH');
    }
    if (record.directory !== location({ project: { id: record.projectId }, item: { id: record.itemId } }).directory
      && request.trustedMigrationPath === undefined) fail('BOT_MIGRATION_PATH_AUTHORITY_REQUIRED');
  };
  const validateReservation = (record: CheckoutOwner | null, reservation: Reservation | undefined, request: MigrationRequest = {}) => {
    if (!record || !reservation || JSON.stringify(publicationOwner(record)) !== JSON.stringify(reservation.owner)
      || record.branch !== `bot/${record.itemId}` || !record.gitDirectory || !record.gitIdentity || !record.directoryIdentity) fail('BOT_PUBLICATION_OWNERSHIP');
    validateDirectory(request, record);
    return { record, reservation };
  };
  const validateRecord = async (request: CheckoutIdentityRequest, record: CheckoutOwner) => {
    if (!record || record.projectId !== request.project.id || record.itemId !== request.item.id || record.botId !== request.bot.id
      || request.item.botId && request.item.botId !== request.bot.id
      || record.branch !== `bot/${request.item.id}`
      || record.projectPath !== await fs.realpath(request.project.path)
      || await repositoryId(request.project.path, record) !== record.repositoryId
      || request.item.worktree && request.item.worktree !== record.directory
      || request.item.branch && request.item.branch !== record.branch
      || request.item.publicationBranch !== undefined && request.item.publicationBranch !== record.publicationBranch
      || request.key && request.key !== record.key) fail('BOT_WORKTREE_OWNERSHIP');
    validateDirectory(request, record);
  };
  const verifyCheckout = async (request: CheckoutIdentityRequest, record: CheckoutOwner) => {
    await validateRecord(request, record);
    await verifyCheckoutDirectory(request.project.path, record, record.state === 'adopting' ? adoptionOf(record).resultSha : undefined);
  };
  const removalFinished = async (request: CheckoutIdentityRequest, record: CheckoutOwner) => {
    await validateRecord(request, record);
    const topology = await getWorktrees(request.project.path);
    if (await exists(record.directory) || topology.some((entry) => path.resolve(entry.path) === record.directory)) return false;
    if (topology.some((entry) => entry.branch === record.branch)) fail('BOT_WORKTREE_OWNERSHIP');
    const refs = (await botGit(request.project.path, ['for-each-ref', '--format=%(objectname)', `refs/heads/${record.branch}`])).trim();
    if (refs) {
      if (refs !== record.removeHead) fail('BOT_WORKTREE_BRANCH_CHANGED');
      await botGit(request.project.path, ['update-ref', '-d', `refs/heads/${record.branch}`, refs]);
    }
    await save(request, { ...record, state: 'removed' });
    return true;
  };
  return { root, location, read, requireRecord, saveJson, save, locked, reservationsFile, repositoryLocked,
    readReservations, validateReservation, validateRecord, verifyCheckout, removalFinished };
}
export type CheckoutOwnerStore = ReturnType<typeof createCheckoutOwner>;

export function createNativeCheckoutOwner(dataDir: string): NativeCheckoutOwner {
  const root = path.join(dataDir, 'bot-worktrees', 'native');
  const location = ({ owner }: NativeCheckoutRequest) => {
    const key = createHash('sha256').update(owner.sessionId).digest('hex');
    return { file: path.join(root, `${key}.json`), directory: path.join(root, key), branch: `bot-native/${key}` };
  };
  const read = async (request: NativeCheckoutRequest): Promise<NativeCheckoutRecord | null> => {
    try { return nativeCheckoutRecordSchema.parse(JSON.parse(await fs.readFile(location(request).file, 'utf8'))); }
    catch (error) { if (requiredFailureProperty(error, 'code') === 'ENOENT') return null; throw error; }
  };
  const locked = async <Result>(request: NativeCheckoutRequest, operation: () => Promise<Result>): Promise<Result> => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return withSourceControlFileLock(`${location(request).file}.lock`, operation, { waitMs: 10_000 });
  };
  const save = (request: NativeCheckoutRequest, record: NativeCheckoutRecord) =>
    saveJson(location(request).file, nativeCheckoutRecordSchema.parse(record));
  const verifyCheckout = async (request: NativeCheckoutRequest, record: NativeCheckoutRecord): Promise<void> => {
    const expected = location(request);
    if (record.owner.kind !== request.owner.kind || record.owner.sessionId !== request.owner.sessionId
      || record.owner.botId !== request.owner.botId || record.projectId !== request.project.id
      || record.projectPath !== await fs.realpath(request.project.path)
      || record.repositoryId !== await repositoryIdOf(request.project.path)
      || record.directory !== expected.directory || record.branch !== expected.branch) fail('BOT_WORKTREE_OWNERSHIP');
    switch (record.state) {
      case 'preparing': return fail('BOT_WORKTREE_CREATE_UNSETTLED');
      case 'adopting':
        return verifyCheckoutDirectory(request.project.path, record, record.adoption.resultSha);
      case 'ready':
        return verifyCheckoutDirectory(request.project.path, record);
      default:
        record satisfies never;
        return fail('BOT_WORKTREE_OWNERSHIP');
    }
  };
  const verify = async (request: NativeCheckoutRequest, record: NativeCheckoutRecord): Promise<NativeCheckoutBinding> => {
    await verifyCheckout(request, record);
    switch (record.state) {
      case 'preparing':
      case 'adopting': return fail('BOT_WORKTREE_CREATE_UNSETTLED');
      case 'ready': return Object.freeze({ ...record, owner: Object.freeze(record.owner) });
      default:
        record satisfies never;
        return fail('BOT_WORKTREE_OWNERSHIP');
    }
  };
  return Object.freeze({
    withRead: createNativeCheckoutRead({ locked, read, verify }),
    withCheckpointEvidence: createNativeCheckpointEvidenceRead({ locked, read, verifyCheckout }),
    adoptIsolated: createNativeCheckoutAdoption(dataDir, { locked, read, save, verifyCheckout }),
    ...createNativeCheckoutPublication({ locked, read, save, verify }, createCheckoutOwner(dataDir)),
    create: (request: NativeCheckoutRequest) => locked(request, async () => {
      const previous = await read(request);
      if (previous) return verify(request, previous);
      const { file, directory, branch } = location(request);
      const repositoryId = await repositoryIdOf(request.project.path);
      if (!repositoryId) fail('BOT_WORKTREE_OWNERSHIP');
      if (await exists(directory) || (await botGit(request.project.path, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`])).trim()) fail('BOT_WORKTREE_UNOWNED');
      const record = nativeCheckoutRecordSchema.parse({ version: 1, owner: request.owner,
        projectId: request.project.id, projectPath: await fs.realpath(request.project.path), repositoryId,
        identityId: 'local', directory, branch, ...await localBotCheckoutBase(request.project.path), state: 'preparing' });
      await saveJson(file, record);
      await botGit(request.project.path, ['-c', 'core.longpaths=true', 'worktree', 'add', '--no-checkout', '--detach', directory, record.baseSha]);
      const gitDirectory = (await botGit(directory, ['rev-parse', '--absolute-git-dir'])).trim();
      const prepared = { ...record, gitDirectory, gitIdentity: statId(await fs.stat(gitDirectory)),
        directoryIdentity: statId(await fs.lstat(directory)) };
      await saveJson(file, prepared);
      const { run } = await createBotCheckoutGit(directory);
      await run(['-c', 'core.longpaths=true', 'checkout', '--detach', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', record.baseSha]);
      await botGit(directory, ['update-ref', `refs/heads/${branch}`, record.baseSha, '0'.repeat(40)]);
      await botGit(directory, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
      const binding = await verify(request, { ...prepared, state: 'ready' });
      await saveJson(file, binding);
      return binding;
    }),
    resolve: (request: NativeCheckoutRequest) => locked(request, async () => {
      const record = await read(request);
      return record ? verify(request, record) : null;
    }),
    inspect: (input: NativeCheckoutRequest, admission: NativeCheckoutInspectionAdmission) => {
      const request = Object.freeze({ project: Object.freeze({ ...input.project }),
        owner: Object.freeze(nativeCheckoutOwnerKeySchema.parse(input.owner)) });
      return locked(request, async () => {
        const inspectState = async () => {
          const project = await registeredTransferProject(request.project.path, admission.readSettings);
          if (project.id !== request.project.id) fail('BOT_WORKTREE_OWNERSHIP');
          const record = await read(request);
          if (!record) fail('BOT_WORKTREE_OWNERSHIP');
          const binding = await verify(request, record);
          await clean(binding, true);
          const { run } = await createBotCheckoutGit(binding.directory);
          if ((await run(['ls-files', '-v', '-z'])).split('\0').filter(Boolean).some((entry) => !entry.startsWith('H '))) fail('BOT_ISOLATED_INDEX_FLAGS');
          return { binding, headSha: (await botGit(binding.directory, ['rev-parse', 'HEAD'])).trim() };
        };
        await admission.assertCurrent(request);
        const before = await inspectState();
        const snapshot = await readCheckoutSnapshot(before.binding.directory,
          { baseSha: before.binding.baseSha, baseBranch: before.binding.baseBranch, remoteSha: null });
        await admission.assertCurrent(request);
        const after = await inspectState();
        if (JSON.stringify(before.binding) !== JSON.stringify(after.binding)) fail('BOT_WORKTREE_OWNERSHIP');
        if (before.headSha !== snapshot.headSha || after.headSha !== snapshot.headSha) fail('BOT_GIT_HEAD_CHANGED');
        return snapshot;
      });
    },
  });
}
