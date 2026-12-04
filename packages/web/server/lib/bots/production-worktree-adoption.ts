import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { sha } from './services/contracts.js';
import { advanceBotCheckout, botGit, createBotCheckoutGit } from './production-git.js';
import { parseSnapshotMetadata, sameBotMigrationPath, sameTransferSource, transferCaps } from '../spaces/transfer-bundle.js';
import type { transferSourceSchema } from '../spaces/transfer-bundle.js';
import { requiredFailureProperty } from '../spaces/failure.js';
import { adoptionOf, associationSchema, fail, nativeAssociationSchema, nativeCheckoutOwnerKeySchema, sourceOfRecord } from './production-worktree-contracts.js';
import type { AdoptionRequest, CheckoutOptions, CheckoutOwner, MigrationRequest, NativeCheckoutAdoptionAdmission,
  NativeCheckoutAdoptionRequest, NativeCheckoutRecord, NativeCheckoutRequest } from './production-worktree-contracts.js';
import type { CheckoutOwnerStore } from './production-worktree-owner.js';
import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';

type AdoptionCheckout = Pick<CheckoutOwner, 'directory' | 'branch'>;
type TransferAssociation = { readonly spaceId: string; readonly source: z.output<typeof transferSourceSchema> };
export const clean = async (record: Pick<AdoptionCheckout, 'directory'>, includeIgnored = false) => {
  const { run } = await createBotCheckoutGit(record.directory);
  if ((await run(['status', '--porcelain=v1', '-z', '--untracked-files=all', ...(includeIgnored ? ['--ignored=matching'] : [])])).length) fail('BOT_WORKTREE_DIRTY');
};
const requireAncestor = async (directory: string, ancestor: string, descendant: string) => {
  let found;
  try { found = (await botGit(directory, ['merge-base', ancestor, descendant])).trim(); }
  catch { fail('BOT_ISOLATED_ANCESTRY'); }
  if (found !== ancestor) fail('BOT_ISOLATED_ANCESTRY');
};
const adoptionState = async (record: AdoptionCheckout) => {
  const { run } = await createBotCheckoutGit(record.directory);
  if ((await run(['ls-files', '-v', '-z'])).split('\0').filter(Boolean).some((entry) => !entry.startsWith('H '))) fail('BOT_ISOLATED_INDEX_FLAGS');
  if ((await run(['diff-files', '--name-only', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--'])).length
    || (await run(['ls-files', '--others', '-z'])).length) fail('BOT_ISOLATED_ADOPTION_UNSETTLED');
  return { headSha: sha.parse((await run(['rev-parse', 'HEAD'])).trim()),
    treeSha: sha.parse((await run(['write-tree'])).trim()) };
};

const verifyPromotedAssociation = async (
  owner: { readonly dataDir: string; readonly directory: string; readonly source: TransferAssociation['source'] },
  association: TransferAssociation,
  result: { readonly resultSha: string; readonly trustedMigrationPath: MigrationRequest['trustedMigrationPath'] }) => {
  const { resultSha, trustedMigrationPath } = result;
  if (!sameTransferSource(owner.source, association.source)) fail('BOT_ISOLATED_SOURCE_MISMATCH');
  let handle;
  try { handle = await fs.open(path.join(owner.dataDir, 'space-transfer', `${association.spaceId}.json`), 'r'); }
  catch (error) {
    if (requiredFailureProperty(error, 'code') === 'ENOENT') fail('BOT_ISOLATED_RESULT_NOT_PROMOTED');
    throw error;
  }
  let metadata;
  try {
    const limit = transferCaps().metadataBytes;
    if ((await handle.stat()).size > limit) fail('BOT_ISOLATED_SOURCE_MISMATCH');
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > limit) fail('BOT_ISOLATED_SOURCE_MISMATCH');
    metadata = parseSnapshotMetadata(JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')), association.spaceId);
  } finally { await handle.close(); }
  const resultRef = `refs/openchamber/spaces/${association.spaceId}/result`;
  if (Boolean(metadata.trustedMigrationPath) !== Boolean(trustedMigrationPath)
    || trustedMigrationPath && !sameBotMigrationPath(metadata.trustedMigrationPath, trustedMigrationPath)) fail('BOT_MIGRATION_PATH_AUTHORITY_MISMATCH');
  if (!metadata.source || !sameTransferSource(metadata.source, association.source) || metadata.directory !== owner.directory
    || (await botGit(owner.directory, ['for-each-ref', '--format=%(objectname)', metadata.ref])).trim() !== metadata.start
    || (await botGit(owner.directory, ['for-each-ref', '--format=%(objectname)', resultRef])).trim() !== resultSha) fail('BOT_ISOLATED_RESULT_NOT_PROMOTED');
  return resultRef;
};

async function materializeCheckoutAdoption(record: AdoptionCheckout,
  { fromSha, resultSha }: Pick<NonNullable<CheckoutOwner['adoption']>, 'fromSha' | 'resultSha'>,
  mutation: { readonly verifyCheckout: () => Promise<void>; readonly advanceCheckout: NonNullable<CheckoutOptions['advanceCheckout']> }) {
  const fromTree = (await botGit(record.directory, ['rev-parse', `${fromSha}^{tree}`])).trim();
  const resultTree = (await botGit(record.directory, ['rev-parse', `${resultSha}^{tree}`])).trim();
  let observed = await adoptionState(record);
  if (observed.headSha === fromSha && observed.treeSha === fromTree) {
    await mutation.verifyCheckout();
    await mutation.advanceCheckout({ directory: record.directory, fromSha, resultSha });
    observed = await adoptionState(record);
  }
  if (observed.treeSha !== resultTree || ![fromSha, resultSha].includes(observed.headSha)) fail('BOT_ISOLATED_ADOPTION_UNSETTLED');
  await mutation.verifyCheckout();
  const branchHead = (await botGit(record.directory, ['rev-parse', `refs/heads/${record.branch}`])).trim();
  if (![fromSha, resultSha].includes(branchHead)) fail('BOT_ISOLATED_ADOPTION_UNSETTLED');
  if (branchHead === fromSha) await botGit(record.directory, ['update-ref', `refs/heads/${record.branch}`, resultSha, fromSha]);
  await botGit(record.directory, ['symbolic-ref', 'HEAD', `refs/heads/${record.branch}`]);
  await clean(record, true);
  if ((await botGit(record.directory, ['rev-parse', 'HEAD'])).trim() !== resultSha) fail('BOT_GIT_HEAD_CHANGED');
}

export function createCheckoutAdoption({ dataDir, context }: Pick<CheckoutOptions, 'dataDir' | 'context'>,
  owner: CheckoutOwnerStore, advanceCheckout: NonNullable<CheckoutOptions['advanceCheckout']>) {
  const { locked, requireRecord, verifyCheckout, save } = owner;
  const verifyAssociation = (record: CheckoutOwner, association: z.output<typeof associationSchema>,
    result: { readonly resultSha: string; readonly trustedMigrationPath: MigrationRequest['trustedMigrationPath'] }) =>
    verifyPromotedAssociation({ dataDir, directory: record.directory, source: sourceOfRecord(record) }, association, result);
  return async (request: AdoptionRequest) => {
    const resultSha = sha.parse(request.resultSha);
    const suppliedAssociation = request.association === undefined ? undefined : associationSchema.parse(request.association);
    const spaceId = request.spaceId === undefined ? undefined : z.string().regex(/^[a-f0-9]{12}$/).parse(request.spaceId);
    return locked(request, async () => {
      let record = await requireRecord(request);
      await verifyCheckout(request, record);
      const association = spaceId ? { spaceId, source: sourceOfRecord(record) } : suppliedAssociation;
      if (suppliedAssociation && association && JSON.stringify(suppliedAssociation) !== JSON.stringify(association)) fail('BOT_ISOLATED_SOURCE_MISMATCH');
      if (!request.bot.isolated) fail('BOT_ISOLATION_REQUIRED');
      if (!['ready', 'adopting'].includes(record.state)) fail('BOT_WORKTREE_CREATE_UNSETTLED');
      if (record.adoption?.association && (!association || JSON.stringify(record.adoption.association) !== JSON.stringify(association))) fail('BOT_ISOLATED_SOURCE_MISMATCH');
      const associatedRef = association && await verifyAssociation(record, association, { resultSha, trustedMigrationPath: request.trustedMigrationPath });
      const { binding } = await context.github(request);
      if (binding.identityId !== record.identityId || binding.identityRevision !== record.identityRevision) fail('BOT_IDENTITY_CHANGED');
      if ((await botGit(record.directory, ['cat-file', '-t', resultSha])).trim() !== 'commit') fail('BOT_ISOLATED_RESULT_INVALID');
      await requireAncestor(record.directory, record.baseSha, resultSha);
      if (record.state === 'ready') {
        await clean(record, true);
        const refs = (await botGit(record.directory, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/openchamber/spaces/'])).trim().split(/\r?\n/);
        const resultRef = associatedRef ?? refs.find((entry) => /^refs\/openchamber\/spaces\/[a-f0-9]{12}\/result [a-f0-9]{40}$/.test(entry) && entry.endsWith(` ${resultSha}`))?.split(' ')[0];
        if (!resultRef) fail('BOT_ISOLATED_RESULT_NOT_PROMOTED');
        const fromSha = sha.parse((await botGit(record.directory, ['rev-parse', 'HEAD'])).trim());
        await requireAncestor(record.directory, fromSha, resultSha);
        if (fromSha === resultSha) {
          await adoptionState(record);
          return { headSha: resultSha };
        }
        const adoption: NonNullable<CheckoutOwner['adoption']> = { fromSha, resultSha, resultRef };
        if (association) adoption.association = association;
        record = { ...record, state: 'adopting', adoption };
        await save(request, record);
      } else if (adoptionOf(record).resultSha !== resultSha) fail('BOT_ISOLATED_ADOPTION_PENDING');
      const { fromSha } = adoptionOf(record);
      await requireAncestor(record.directory, fromSha, resultSha);
      await materializeCheckoutAdoption(record, adoptionOf(record), { verifyCheckout: () => verifyCheckout(request, record), advanceCheckout });
      const { adoption: _adoption, ...ready } = record;
      await save(request, { ...ready, state: 'ready' });
      return { headSha: resultSha };
    });
  };
}

type NativeAdoptionStore = {
  readonly locked: <Result>(request: NativeCheckoutRequest, operation: () => Promise<Result>) => Promise<Result>;
  readonly read: (request: NativeCheckoutRequest) => Promise<NativeCheckoutRecord | null>;
  readonly save: (request: NativeCheckoutRequest, record: NativeCheckoutRecord) => Promise<void>;
  readonly verifyCheckout: (request: NativeCheckoutRequest, record: NativeCheckoutRecord) => Promise<void>;
};

export function createNativeCheckoutAdoption(dataDir: string, owner: NativeAdoptionStore) {
  return async (input: NativeCheckoutAdoptionRequest, admission: NativeCheckoutAdoptionAdmission) => {
    const association = nativeAssociationSchema.parse(input.association);
    const request = Object.freeze({ project: Object.freeze({ ...input.project }),
      owner: Object.freeze(nativeCheckoutOwnerKeySchema.parse(input.owner)), resultSha: sha.parse(input.resultSha),
      association: Object.freeze({ ...association, source: Object.freeze(association.source) }) });
    return owner.locked(request, async () => {
      let record = await owner.read(request);
      if (!record) fail('BOT_WORKTREE_OWNERSHIP');
      const project = await registeredTransferProject(request.project.path, admission.readSettings);
      if (project.id !== request.project.id) fail('BOT_WORKTREE_OWNERSHIP');
      await owner.verifyCheckout(request, record);
      const { resultSha, association } = request;
      const source = { kind: 'native-bot-checkout' as const, projectDirectory: record.projectPath, projectId: record.projectId,
        botId: record.owner.botId, sessionId: record.owner.sessionId };
      const resultRef = await verifyPromotedAssociation({ dataDir, directory: record.directory, source },
        association, { resultSha, trustedMigrationPath: undefined });
      if ((await botGit(record.directory, ['cat-file', '-t', resultSha])).trim() !== 'commit') fail('BOT_ISOLATED_RESULT_INVALID');
      await requireAncestor(record.directory, record.baseSha, resultSha);
      switch (record.state) {
        case 'preparing': return fail('BOT_WORKTREE_CREATE_UNSETTLED');
        case 'ready': {
          await clean(record, true);
          await admission.assertCurrent(request);
          const observed = await adoptionState(record);
          await requireAncestor(record.directory, observed.headSha, resultSha);
          if (observed.headSha === resultSha) return { headSha: resultSha };
          record = { ...record, state: 'adopting', adoption: { fromSha: observed.headSha, resultSha, resultRef, association } };
          await owner.save(request, record);
          break;
        }
        case 'adopting':
          if (record.adoption.resultSha !== resultSha) fail('BOT_ISOLATED_ADOPTION_PENDING');
          if (record.adoption.resultRef !== resultRef
            || JSON.stringify(record.adoption.association) !== JSON.stringify(association)) fail('BOT_ISOLATED_SOURCE_MISMATCH');
          await admission.assertCurrent(request);
          break;
        default:
          record satisfies never;
          return fail('BOT_WORKTREE_OWNERSHIP');
      }
      await requireAncestor(record.directory, record.adoption.fromSha, resultSha);
      const adopting = record;
      await materializeCheckoutAdoption(adopting, adopting.adoption,
        { verifyCheckout: () => owner.verifyCheckout(request, adopting), advanceCheckout: advanceBotCheckout });
      const { adoption: _adoption, ...ready } = adopting;
      await owner.save(request, { ...ready, state: 'ready' });
      return { headSha: resultSha };
    });
  };
}
