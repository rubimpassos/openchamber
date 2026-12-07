import fs from 'node:fs/promises';
import path from 'node:path';
import { createCodeIn } from '../spaces/code-in.js';
import { createCodeOut } from '../spaces/code-out.js';
import { line, spaceRefPrefix, startRef, withTransferErrorDetails } from '../spaces/code-transfer.js';
import type { HostGit } from '../spaces/code-transfer.js';
import type { CodeOutOptions } from '../spaces/code-out-contracts.js';
import { checkpointParentRef, requireCheckpointParent } from '../spaces/code-out-checkpoint.js';
import type { CheckpointParent } from '../spaces/code-out-checkpoint.js';
import { requiredFailureProperty } from '../spaces/failure.js';
import { parseJson } from '../spaces/json.js';
import type { TransferOwner } from '../spaces/code-in.js';
import type { BundleDirectory, SnapshotMetadata, TransferCaps } from '../spaces/transfer-bundle-contracts.js';
import { createHostGit } from '../spaces/host-git.js';
import { runCommand } from '../spaces/run-command.js';
import { bundleFailure, checkSnapshotChain, importBundle, nativeBotCheckoutSourceSchema, parseSnapshotMetadata, sameBotMigrationPath, sameTransferSource, withBundleDirectory, writeBundle } from '../spaces/transfer-bundle.js';
import { trustedFolders } from './git-trust.js';

export interface AgentSpaceTransferOptions {
  readonly dataDir: string;
  readonly caps: TransferCaps;
  readonly git?: HostGit | undefined;
  readonly resolveGitPath?: (() => string) | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}
type TransferSource = NonNullable<TransferOwner['source']>;
type MigrationPath = TransferOwner['trustedMigrationPath'];
const hasFailureDetails = (value: unknown): value is { details?: unknown } => value != null;

export function createAgentSpaceTransfer({ dataDir, caps, git: suppliedGit, resolveGitPath = () => 'git', environment = process.env }: AgentSpaceTransferOptions) {
  const git = suppliedGit ?? createHostGit({ runCommand: (_file, args, options) => runCommand(resolveGitPath(), args, options), environment });
  const codeIn = createCodeIn({ git, place: null });
  const codeOut = createCodeOut({ git, place: null });
  const root = path.join(dataDir, 'space-transfer');
  const metadataFile = (spaceId: string) => path.join(root, `${spaceId}.json`);
  const inProject = async <Result>(directory: string, work: (context: BundleDirectory) => Promise<Result>): Promise<Result> => withBundleDirectory({ caps, environment, gitPath: resolveGitPath(), trust: await trustedFolders(directory) }, work);
  const shallowRoots = async (safe: HostGit, directory: string) => {
    const file = path.resolve(directory, line(await safe.output(directory, ['rev-parse', '--git-path', 'shallow'])));
    try {
      const handle = await fs.open(file, 'r');
      try {
        if ((await handle.stat()).size > caps.metadataBytes) throw bundleFailure('agent_metadata_too_large');
        const bytes = Buffer.alloc(caps.metadataBytes + 1);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead > caps.metadataBytes) throw bundleFailure('agent_metadata_too_large');
        return bytes.subarray(0, bytesRead).toString('utf8').split('\n').filter(Boolean);
      } finally { await handle.close(); }
    } catch (error) { if (requiredFailureProperty(error, 'code') === 'ENOENT') return []; throw error; }
  };
  const saveSnapshot = async (metadata: SnapshotMetadata, spaceId: string) => {
    const body = JSON.stringify(metadata);
    if (Buffer.byteLength(body) > caps.metadataBytes) throw bundleFailure('agent_metadata_too_large');
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await withBundleDirectory({ caps, environment, temporaryDirectory: root }, async ({ directory }) => {
      const file = path.join(directory, 'metadata.json');
      await fs.writeFile(file, body, { flag: 'wx', mode: 0o600 });
      await fs.link(file, metadataFile(spaceId));
    });
  };
  const reconstruct = async (directory: string, spaceId: string, base: string | null | undefined) => inProject(directory, async ({ git: safe }) => {
    if (base == null || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) throw bundleFailure('agent_snapshot_missing');
    const start = line(await safe.output(directory, ['rev-parse', '--verify', startRef(spaceId)]));
    const mode = start === base ? 'clean' : 'uncommitted';
    const staged = mode === 'clean' ? base : line(await safe.output(directory, ['rev-parse', `${start}^`]));
    const metadata = parseSnapshotMetadata({ version: 1, directory, mode, base, staged, start,
      repository: path.resolve(line(await safe.output(directory, ['rev-parse', '--show-toplevel']))),
      prefix: line(await safe.output(directory, ['rev-parse', '--show-prefix'])),
      objectFormat: line(await safe.output(directory, ['rev-parse', '--show-object-format'])),
      shallow: await shallowRoots(safe, directory), ref: startRef(spaceId), branch: null, identity: { name: '', email: '' },
    }, spaceId);
    await checkSnapshotChain(safe, directory, metadata);
    await saveSnapshot(metadata, spaceId);
    return metadata;
  });

  const readMetadata = async (spaceId: string) => {
    let file;
    try { file = await fs.open(metadataFile(spaceId), 'r'); }
    catch (error) {
      if (requiredFailureProperty(error, 'code') === 'ENOENT') return null;
      throw bundleFailure('agent_snapshot_unreadable');
    }
    let metadata;
    try {
      if ((await file.stat()).size > caps.metadataBytes) throw bundleFailure('agent_metadata_too_large');
      const bytes = Buffer.alloc(caps.metadataBytes + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead > caps.metadataBytes) throw bundleFailure('agent_metadata_too_large');
      try { metadata = parseSnapshotMetadata(parseJson(bytes.subarray(0, bytesRead).toString('utf8')), spaceId); }
      catch (error) { if (error instanceof SyntaxError) throw bundleFailure('agent_metadata_invalid'); throw error; }
    } finally { await file.close(); }
    return metadata;
  };
  const readSnapshot = async (directory: string, spaceId: string, legacyBase: string | null | undefined, source: TransferSource = { kind: 'project', directory }, trustedMigrationPath?: MigrationPath) => {
    const metadata = await readMetadata(spaceId);
    if (!metadata) {
      if (source.kind === 'project') return reconstruct(directory, spaceId, legacyBase);
      throw bundleFailure('agent_snapshot_missing');
    }
    if (metadata.directory !== directory) throw bundleFailure('agent_project_mismatch');
    if (!sameTransferSource(metadata.source ?? { kind: 'project', directory: metadata.directory }, source)) throw bundleFailure('agent_source_mismatch');
    if (Boolean(metadata.trustedMigrationPath) !== Boolean(trustedMigrationPath)
      || trustedMigrationPath && !sameBotMigrationPath(metadata.trustedMigrationPath, trustedMigrationPath)) throw bundleFailure('agent_source_mismatch');
    return inProject(directory, async ({ git: safe }) => {
      if (line(await safe.output(directory, ['rev-parse', '--verify', startRef(spaceId)])) !== metadata.start) throw bundleFailure('agent_snapshot_changed');
      await checkSnapshotChain(safe, directory, metadata);
      return parseSnapshotMetadata({ ...metadata, shallow: await shallowRoots(safe, directory) }, spaceId);
    });
  };

  const snapshot = async (directory: string, spaceId: string, mode: string, source: TransferSource = { kind: 'project', directory }, trustedMigrationPath?: MigrationPath) => {
    try { await fs.lstat(metadataFile(spaceId)); throw bundleFailure('agent_snapshot_exists'); }
    catch (error) { if (requiredFailureProperty(error, 'code') !== 'ENOENT') throw error; }
    const taken = await codeIn.takeSnapshot({ repository: directory, spaceId, mode });
    try {
      const shallow = await inProject(directory, ({ git: safe }) => shallowRoots(safe, directory));
      const metadataInput = { ...taken, version: 1, directory, mode, shallow, source };
      if (trustedMigrationPath) Object.assign(metadataInput, { trustedMigrationPath });
      const metadata = parseSnapshotMetadata(metadataInput, spaceId);
      await saveSnapshot(metadata, spaceId);
      return metadata;
    } catch (error) {
      try { await codeIn.removeSpaceRefs({ repository: directory, spaceId }); }
      catch (cleanup) {
        if (!hasFailureDetails(error)) throw new TypeError(`Cannot read properties of ${error} (reading 'details')`);
        error.details = withTransferErrorDetails(error.details, { refNotRemoved: taken.ref, cleanupCode: requiredFailureProperty(cleanup, 'code') });
      }
      throw error;
    }
  };

  const exportSnapshot = async (directory: string, spaceId: string, file: string, source?: TransferSource, trustedMigrationPath?: MigrationPath, checkpoint?: CheckpointParent) => {
    const metadata = await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath);
    if (checkpoint && metadata.source?.kind !== 'native-bot-checkout') throw bundleFailure('agent_source_mismatch');
    await inProject(directory, async ({ git: safe }) => {
      if (checkpoint) {
        if (checkpoint.start !== metadata.start) throw bundleFailure('agent_snapshot_changed');
        await requireCheckpointParent(safe, { ...checkpoint, top: directory, spaceId, objectFormat: metadata.objectFormat });
      }
      const ref = checkpoint ? checkpointParentRef({ ...checkpoint, spaceId }) : metadata.ref;
      await writeBundle(safe, directory, file, { caps, revisions: [ref] });
    });
    return metadata;
  };

  const promote = async (directory: string, spaceId: string, file: string, expected: Readonly<{ start: string; result: string; parent?: string | undefined }>, source?: TransferSource, trustedMigrationPath?: MigrationPath) => {
    const metadata = await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath);
    if (metadata.start !== expected.start) throw bundleFailure('agent_snapshot_changed');
    const checkpoint = expected.parent === undefined ? null : Object.freeze({ start: metadata.start, parent: expected.parent });
    if (checkpoint && metadata.source?.kind !== 'native-bot-checkout') throw bundleFailure('agent_source_mismatch');
    const resultSource: NonNullable<CodeOutOptions['resultSource']> = async ({ g, directory: temporary, top, start, objectFormat }) => {
      const quarantine = path.join(temporary, 'bundle.git');
      await g.output(temporary, ['init', '--quiet', '--bare', '--template=', `--object-format=${objectFormat}`, quarantine]);
      const objects = path.resolve(top, line(await g.output(top, ['rev-parse', '--git-path', 'objects'])));
      await fs.writeFile(path.join(quarantine, 'objects/info/alternates'), `${objects}\n`);
      if (metadata.shallow.length) await fs.writeFile(path.join(quarantine, 'shallow'), `${metadata.shallow.join('\n')}\n`);
      const ref = `${spaceRefPrefix(spaceId)}result`;
      await importBundle(g, quarantine, file, { caps, objectFormat, id: expected.result, ref, prerequisite: start });
      await g.output(quarantine, ['update-ref', 'refs/openchamber/result', expected.result]);
      return { quarantine, result: expected.result, unmerged: { count: 0, paths: [] } };
    };
    const receiver = createCodeOut({ git, place: null, resultSource, checkpointStart: async () => metadata.start });
    const request = { repository: directory, spaceId,
      spacePath: `/spaces/${spaceId}/bundle`, timeoutMs: caps.timeoutMs, maxTransferBytes: caps.bundleBytes };
    if (checkpoint) {
      const nativeSource = nativeBotCheckoutSourceSchema.parse(metadata.source);
      const summary = await receiver.snapshotNativeCheckpoint({ ...request, source: nativeSource, parent: checkpoint.parent });
      return { ...summary, association: { spaceId, source: nativeSource } };
    }
    return receiver.bringCodeOut(request);
  };

  return {
    snapshot, readSnapshot, readMetadata, exportSnapshot, promote,
    forgetSnapshot: (spaceId: string) => fs.rm(metadataFile(spaceId), { force: true }),
    applyState: async (directory: string, spaceId: string, source?: TransferSource, trustedMigrationPath?: MigrationPath) => {
      await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath);
      return codeOut.describeApplyState({ repository: directory, spaceId });
    },
    applyBranch: async (directory: string, spaceId: string, branch: string, source?: TransferSource, trustedMigrationPath?: MigrationPath) => {
      await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath);
      return codeOut.applyAsBranch({ repository: directory, spaceId, branch });
    },
    applyChanges: async (directory: string, spaceId: string, source?: TransferSource, trustedMigrationPath?: MigrationPath) => {
      await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath);
      return codeOut.applyAsChanges({ repository: directory, spaceId });
    },
    removeRefs: async (directory: string, spaceId: string, source: TransferSource = { kind: 'project', directory }, trustedMigrationPath?: MigrationPath) => {
      try { await readSnapshot(directory, spaceId, undefined, source, trustedMigrationPath); }
      catch (error) {
        if (requiredFailureProperty(error, 'code') !== 'agent_snapshot_missing') throw error;
        if (source.kind !== 'project') {
          const refs = await inProject(directory, ({ git: safe }) => safe.output(directory, ['for-each-ref', '--format=%(refname)', spaceRefPrefix(spaceId)]));
          if (refs.trim()) throw error;
          return [];
        }
      }
      const refs = await codeIn.removeSpaceRefs({ repository: directory, spaceId });
      await fs.rm(metadataFile(spaceId), { force: true });
      return refs;
    },
  };
}
