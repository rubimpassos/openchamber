import { z } from 'zod';
import { BotServiceError, branch as branchSchema, githubTarget, sha, text } from './services/contracts.js';
import { botMigrationPathSchema, nativeBotCheckoutSourceSchema, transferSourceSchema } from '../spaces/transfer-bundle.js';
import type { BotItem } from './schema.js';
import type { BotDefinition } from './config.js';
import type { createBotServiceContext } from './service-context.js';
import type { advanceBotCheckout } from './production-git.js';
import type { removeWorktree } from '../git/service.js';
import type { ReadTransferProjectSettings } from '../agent-server/registered-transfer-project.js';

export function fail(code: string): never {
  throw new BotServiceError(code, 'The bot checkout could not be verified. Retained files and refs require inspection.');
}
export const associationSchema = z.object({ spaceId: z.string().regex(/^[a-f0-9]{12}$/),
  source: transferSourceSchema }).strict().refine((value) => value.source.kind === 'bot-checkout');
export const nativeAssociationSchema = z.object({ spaceId: z.string().regex(/^[a-f0-9]{12}$/),
  source: nativeBotCheckoutSourceSchema }).strict();
const adoptionFields = { fromSha: sha, resultSha: sha,
  resultRef: z.string().regex(/^refs\/openchamber\/spaces\/[a-f0-9]{12}\/result$/) };
export const ownerFields = { version: z.literal(1), projectId: text, projectPath: text, itemId: text, botId: text,
  repositoryId: text, key: text, directory: text, branch: branchSchema, baseBranch: branchSchema, baseSha: sha,
  identityId: text, identityRevision: z.number().int().positive(),
  gitDirectory: text.optional(), gitIdentity: text.optional(), directoryIdentity: text.optional() };
export const ownerSchema = z.object({ ...ownerFields, publicationBranch: branchSchema.optional(),
  state: z.enum(['preparing', 'ready', 'adopting', 'removing', 'removed']), removeHead: sha.optional(),
  adoption: z.object({ ...adoptionFields,
    association: associationSchema.optional() }).strict().optional(),
}).strict().refine((record) => (record.state === 'adopting') === Boolean(record.adoption), 'Only an adopting checkout carries a transfer intent');
export type CheckoutOwner = z.output<typeof ownerSchema>;
export const nativeCheckoutOwnerKeySchema = z.object({
  kind: z.literal('native-session'), botId: text, sessionId: text,
}).strict();
export const nativePublicationIdentitySchema = z.object({
  identityId: text, identityRevision: z.number().int().positive(), target: githubTarget,
}).strict();
export const nativePublicationSchema = nativePublicationIdentitySchema.extend({ publicationBranch: branchSchema }).strict();
const nativeCheckoutFields = {
  version: z.literal(1), owner: nativeCheckoutOwnerKeySchema,
  projectId: text, projectPath: text, repositoryId: text, identityId: z.literal('local'),
  directory: text, branch: branchSchema, baseBranch: branchSchema, baseSha: sha,
  gitDirectory: text.optional(), gitIdentity: text.optional(), directoryIdentity: text.optional(),
  publication: nativePublicationSchema.optional(),
};
export const nativeCheckoutRecordSchema = z.discriminatedUnion('state', [
  z.object({ ...nativeCheckoutFields, state: z.literal('preparing') }).strict(),
  z.object({ ...nativeCheckoutFields, state: z.literal('ready'),
    gitDirectory: text, gitIdentity: text, directoryIdentity: text }).strict(),
  z.object({ ...nativeCheckoutFields, state: z.literal('adopting'),
    gitDirectory: text, gitIdentity: text, directoryIdentity: text,
    adoption: z.object({ ...adoptionFields, association: nativeAssociationSchema }).strict()
      .refine((intent) => intent.resultRef === `refs/openchamber/spaces/${intent.association.spaceId}/result`),
  }).strict(),
]);
export type NativeCheckoutOwnerKey = Readonly<z.output<typeof nativeCheckoutOwnerKeySchema>>;
export type NativeCheckoutRecord = z.output<typeof nativeCheckoutRecordSchema>;
export type NativeCheckoutBinding = Readonly<Omit<Extract<NativeCheckoutRecord, { state: 'ready' }>, 'owner'>>
  & { readonly owner: NativeCheckoutOwnerKey };
export type NativeCheckpointEvidenceBinding = Pick<NativeCheckoutBinding, 'directory' | 'projectPath' | 'projectId' | 'owner'>;
export type NativeCheckoutRequest = {
  readonly project: { readonly id: string; readonly path: string };
  readonly owner: NativeCheckoutOwnerKey;
};
export type NativeCheckoutAdoptionRequest = NativeCheckoutRequest & {
  readonly resultSha: string;
  readonly association: z.output<typeof nativeAssociationSchema>;
};
export type NativeCheckoutAdoptionAdmission = {
  readonly readSettings: ReadTransferProjectSettings;
  readonly assertCurrent: (request: NativeCheckoutAdoptionRequest) => Promise<void>;
};
export type NativeCheckoutInspectionAdmission = {
  readonly readSettings: ReadTransferProjectSettings;
  readonly assertCurrent: (request: NativeCheckoutRequest) => Promise<void>;
};
export type NativePublicationIdentity = Readonly<z.output<typeof nativePublicationIdentitySchema>>
  & { readonly target: Readonly<z.output<typeof githubTarget>> };
export type NativePublication = NativePublicationIdentity & { readonly publicationBranch: string };
export type NativePublicationScope = {
  readonly checkout: NativeCheckoutBinding;
  readonly publication: NativePublication | null;
  readonly publicationBranch: string | null;
};
export const nativeRemoteBranchSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('missing') }).strict(),
  z.object({ kind: z.literal('present'), headSha: sha }).strict(),
]);
export type NativePublicationAdmission = {
  readonly readSettings: ReadTransferProjectSettings;
  readonly assertCurrent: (scope: NativePublicationScope) => Promise<NativePublicationIdentity>;
  readonly readDefaultBranch: (identity: NativePublicationIdentity) => Promise<string>;
  readonly readRemoteBranch: (identity: NativePublicationIdentity, branch: string) => Promise<z.output<typeof nativeRemoteBranchSchema>>;
};
export type NativePublicationView = NativePublication & {
  readonly localBranch: string; readonly directory: string;
};
export interface NativeCheckoutOwner {
  create(request: NativeCheckoutRequest): Promise<NativeCheckoutBinding>;
  resolve(request: NativeCheckoutRequest): Promise<NativeCheckoutBinding | null>;
  inspect(request: NativeCheckoutRequest, admission: NativeCheckoutInspectionAdmission): Promise<CheckoutSnapshot>;
  withRead<Result>(request: NativeCheckoutRequest, admission: NativeCheckoutInspectionAdmission,
    operation: (binding: NativeCheckoutBinding) => Promise<Result>): Promise<Result>;
  withCheckpointEvidence<Result>(request: NativeCheckoutAdoptionRequest, admission: NativeCheckoutAdoptionAdmission,
    operation: (binding: NativeCheckpointEvidenceBinding) => Promise<Result>): Promise<Result>;
  adoptIsolated(request: NativeCheckoutAdoptionRequest, admission: NativeCheckoutAdoptionAdmission): Promise<{ readonly headSha: string }>;
  bindPublication(request: NativeCheckoutRequest & { readonly branch: string }, admission: NativePublicationAdmission): Promise<{ readonly publicationBranch: string }>;
  readPublication(request: NativeCheckoutRequest, admission: Pick<NativePublicationAdmission, 'readSettings' | 'assertCurrent'>): Promise<NativePublicationView | null>;
}
const legacyReservationOwnerSchema = z.object(ownerFields).strict();
export const nativeReservationOwnerSchema = z.object({
  ...nativeCheckoutFields, owner: nativeCheckoutOwnerKeySchema, publication: nativePublicationSchema,
  gitDirectory: text, gitIdentity: text, directoryIdentity: text,
}).strict().refine((record) => record.publication.target.repositoryId === record.repositoryId);
export const reservationsSchema = z.object({ version: z.literal(1), repositoryId: text,
  reservations: z.array(z.object({ publicationBranch: branchSchema,
    owner: z.union([legacyReservationOwnerSchema, nativeReservationOwnerSchema]) }).strict()),
}).strict().refine((registry) => registry.reservations.every((entry) => entry.owner.repositoryId === registry.repositoryId
    && (!('owner' in entry.owner) || entry.owner.publication.publicationBranch === entry.publicationBranch))
  && new Set(registry.reservations.map((entry) => entry.publicationBranch)).size === registry.reservations.length
  && new Set(registry.reservations.map((entry) => 'owner' in entry.owner
    ? JSON.stringify(['native-session', entry.owner.owner.botId, entry.owner.owner.sessionId])
    : JSON.stringify(['legacy-item', entry.owner.botId, entry.owner.itemId]))).size === registry.reservations.length,
'Publication branches and owners must be unique within their repository');
export type Reservations = z.output<typeof reservationsSchema>;
export type Reservation = { readonly publicationBranch: string; readonly owner: z.output<typeof legacyReservationOwnerSchema> };
export type NativeReservation = { readonly publicationBranch: string; readonly owner: z.output<typeof nativeReservationOwnerSchema> };
export const publicationOwner = (record: CheckoutOwner) => Object.fromEntries(Object.entries(record)
  .filter(([key, value]) => Object.hasOwn(ownerFields, key) && value !== undefined));
export const reservedFor = (registry: Reservations, { botId, itemId }: Pick<CheckoutOwner, 'botId' | 'itemId'>) =>
  registry.reservations.find((entry): entry is Reservation => 'itemId' in entry.owner && entry.owner.botId === botId && entry.owner.itemId === itemId);
export type MigrationRequest = { readonly trustedMigrationPath?: z.output<typeof botMigrationPathSchema> | undefined };
export type CheckoutLocation = { readonly project: { readonly id: string }; readonly item: { readonly id: string } };
export type CheckoutItem = Pick<BotItem, 'id' | 'botId' | 'worktree' | 'branch' | 'publicationBranch'> & {
  readonly pr?: object | undefined;
  readonly effects?: readonly Pick<BotItem['effects'][number], 'key' | 'kind' | 'state'>[];
};
export type CheckoutIdentityRequest = MigrationRequest & {
  readonly project: { readonly id: string; readonly path: string };
  readonly bot: Pick<BotDefinition, 'id'>;
  readonly item: Pick<CheckoutItem, 'id' | 'worktree' | 'branch' | 'publicationBranch'> & { readonly botId?: string | undefined };
  readonly key?: string | undefined;
};
export type CheckoutRequest = CheckoutIdentityRequest & { readonly bot: BotDefinition; readonly item: CheckoutItem };
export type Checkout = Pick<CheckoutOwner, 'directory' | 'branch' | 'baseBranch' | 'baseSha'>;
export type CheckoutContext = Pick<ReturnType<typeof createBotServiceContext>, 'github' | 'author'>;
export type CheckoutOptions = {
  readonly dataDir: string;
  readonly context: CheckoutContext;
  readonly readItem: (projectId: string, itemId: string) => Promise<CheckoutItem | null | undefined>;
  readonly disposeInstance?: NonNullable<Parameters<typeof removeWorktree>[1]>['disposeInstance'] | undefined;
  readonly advanceCheckout?: typeof advanceBotCheckout | undefined;
};
export type AdoptionRequest = CheckoutRequest & {
  readonly resultSha: string;
  readonly spaceId?: string;
  readonly association?: z.input<typeof associationSchema>;
};
export type CheckoutSnapshot = {
  readonly baseSha: string; readonly headSha: string; readonly baseBranch: string; readonly remoteSha: string | null;
  readonly changes: { oldPath?: string | undefined; newPath?: string | undefined }[]; readonly diff: string;
  testSha?: string | undefined; fixSha?: string | undefined; testFiles?: string[] | undefined;
};
export const checkoutOf = (record: CheckoutOwner): Checkout => ({ directory: record.directory, branch: record.branch, baseBranch: record.baseBranch, baseSha: record.baseSha });
export const sourceOfRecord = (record: CheckoutOwner) => ({ kind: 'bot-checkout' as const, projectDirectory: record.projectPath,
  projectId: record.projectId, botId: record.botId, itemId: record.itemId, checkoutKey: record.key });

export function adoptionOf(record: CheckoutOwner): NonNullable<CheckoutOwner['adoption']> {
  if (!record.adoption) throw new TypeError('An adopting checkout requires its durable intent');
  return record.adoption;
}
