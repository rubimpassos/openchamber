import { z } from 'zod';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { sameTransferSource } from '../spaces/transfer-bundle.js';
import { createBotAdapterState } from './adapter-state.js';
import { botProofConfigurationSchema } from './config.js';
import type { BotDefinition } from './config.js';
import { admitBotJudgment } from './judge-policy.js';
import type { NativeWorkProofOperation } from './native-work-proof.js';
import { nativeAssociationSchema } from './production-worktree-contracts.js';
import { parseBotStageOutput } from './prompts.js';
import { evaluateRepositoryPolicy, readRepositoryPolicy } from './repository-policy.js';
import type { RepositoryPolicyApprovals } from './repository-policy.types.js';
import { snapshotSchema } from './runtime/input-contracts.js';
import { botJudgmentSchema, botProofSchema } from './schema.js';
import { BotServiceError, sha, text } from './services/contracts.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

const MAX_RECEIPT_BYTES = 256 * 1024;
const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
type Immutable<Value> = Value extends object ? { readonly [Key in keyof Value]: Immutable<Value[Key]> } : Value;
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const json = (value: unknown) => z.json().parse(JSON.parse(JSON.stringify(value)));
const digest = (value: unknown) => digestMutationInput(json(value));
const artifactSchema = z.object({
  id: text, payloadDigest: fingerprint, requirement: text, title: text,
  createdAt: z.number().int().nonnegative(), content: z.string().max(20_000),
}).strict().readonly();
export type NativeWorkJudgmentArtifact = z.output<typeof artifactSchema>;
const candidateSchema = z.object({
  resultSha: sha, association: nativeAssociationSchema,
  snapshot: snapshotSchema, execution: z.object({ spaceId: text, directory: text }).strict(),
  configuration: botProofConfigurationSchema.nullable(), proof: botProofSchema,
}).strict();
const contextSchema = z.object({
  sessionId: text, botId: text, projectId: text, projectDirectory: text,
  workFingerprint: fingerprint, configurationFingerprint: fingerprint,
  candidate: candidateSchema, policyFingerprint: fingerprint, artifacts: z.array(artifactSchema).max(4096),
}).strict().readonly();
export type NativeWorkJudgmentContext = Immutable<z.output<typeof contextSchema>>;
const sourceSchema = z.object({ reviewId: text, sessionId: text, messageId: text }).strict().readonly();
const resultSchema = z.object({
  source: sourceSchema, contextDigest: fingerprint, output: z.string().max(MAX_RECEIPT_BYTES),
}).strict();
const receiptSchema = z.object({
  version: z.literal(1), id: z.string().regex(/^judgment_[a-f0-9]{64}$/),
  context: contextSchema, source: sourceSchema, report: z.string().max(MAX_RECEIPT_BYTES),
  judgment: botJudgmentSchema, requiresAnswer: z.boolean(),
}).strict().readonly().refine((receipt) => {
  const { id, ...contents } = receipt;
  return id === `judgment_${digest(contents)}` && Buffer.byteLength(JSON.stringify(receipt)) <= MAX_RECEIPT_BYTES;
}, 'Native judgment receipt identity or size is invalid');
export type NativeWorkJudgmentReceipt = Immutable<z.output<typeof receiptSchema>>;
const catalogSchema = z.object({ version: z.literal(1), receipts: z.array(receiptSchema).max(4096) }).strict()
  .refine((catalog) => new Set(catalog.receipts.map((entry) => entry.source.reviewId)).size === catalog.receipts.length
    && Buffer.byteLength(JSON.stringify(catalog)) <= MAX_CATALOG_BYTES, 'Native judgment catalog is full or invalid');

export type NativeWorkJudgmentCurrent = {
  readonly local: boolean;
  readonly bot: BotDefinition;
  readonly work: BotWorkSessionBinding;
  readonly candidate: Awaited<ReturnType<NativeWorkProofOperation>>;
  readonly approvals: RepositoryPolicyApprovals;
  readonly artifacts: readonly NativeWorkJudgmentArtifact[];
};
export type NativeWorkJudgmentAdmission = {
  readonly withCurrent: <Result>(sessionId: string,
    operation: (current: NativeWorkJudgmentCurrent) => Promise<Result>) => Promise<Result>;
  readonly readVerifiedResult: (reviewId: string, context: NativeWorkJudgmentContext) => Promise<{
    readonly source: z.output<typeof sourceSchema>;
    readonly contextDigest: string;
    readonly output: string;
  }>;
};
type Options = { readonly dataDir: string; readonly admission: NativeWorkJudgmentAdmission };
function refuse(code: string): never {
  throw new BotServiceError(code, 'Native judgment evidence could not be verified. No automatic action was authorized.');
}
function freeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  for (const entry of Object.values(value)) freeze(entry);
  Object.freeze(value);
}

export function createNativeWorkJudgment({ dataDir, admission }: Options) {
  const records = createBotAdapterState({ dataDir, name: 'native-work-judgment', schema: catalogSchema });
  const capture = async (sessionId: string, current: NativeWorkJudgmentCurrent) => {
    const { local, bot, work } = current;
    if (!local) refuse('BOT_NATIVE_JUDGMENT_UNAVAILABLE');
    const access = bot.projects[work.projectId];
    if (!bot.enabled || !Object.hasOwn(bot.projects, work.projectId) || access !== 'pr' && access !== 'merge') {
      refuse('BOT_PROJECT_ACCESS_REQUIRED');
    }
    if (work.role !== 'work' || work.sessionId !== sessionId || bot.id !== work.botId
      || !work.space || work.space.rootSessionId !== sessionId) {
      refuse('BOT_WORK_SCOPE_MISMATCH');
    }
    const candidate = candidateSchema.parse(current.candidate);
    const { snapshot, proof, configuration, association, execution } = candidate;
    if (candidate.resultSha !== snapshot.headSha || association.spaceId !== work.space.spaceId
      || execution.spaceId !== association.spaceId || execution.directory !== work.directory
      || !sameTransferSource(association.source, { kind: 'native-bot-checkout', botId: bot.id,
        projectId: work.projectId, projectDirectory: work.space.hostDirectory, sessionId })) {
      refuse('BOT_WORK_SCOPE_MISMATCH');
    }
    if (digest(configuration) !== digest(bot.proof ?? null)) refuse('BOT_NATIVE_JUDGMENT_PROOF_MISMATCH');
    const { testFiles } = snapshot;
    switch (proof.status) {
      case 'absent': break;
      case 'passed':
      case 'failed':
      case 'inconclusive':
        if (!configuration || !testFiles?.length || proof.testSha !== snapshot.testSha
          || proof.fixSha !== snapshot.fixSha || proof.fixSha !== snapshot.headSha || proof.testSha === proof.fixSha
          || proof.command !== configuration.command
          || digest(proof.args) !== digest(configuration.args.flatMap((entry) => entry === '{files}' ? testFiles : [entry]))) {
          refuse('BOT_NATIVE_JUDGMENT_PROOF_MISMATCH');
        }
        break;
      default: proof satisfies never;
    }
    const artifacts = z.array(artifactSchema).max(4096).parse(current.artifacts);
    if (bot.artifacts.some((required) => !artifacts.some((entry) => entry.requirement === required.id))) {
      refuse('BOT_ARTIFACTS_MISSING');
    }
    const policy = await readRepositoryPolicy(work.space.hostDirectory, current.approvals);
    const evaluation = evaluateRepositoryPolicy(policy, snapshot.changes);
    const context = contextSchema.parse(json({
      sessionId, botId: bot.id, projectId: work.projectId, projectDirectory: work.space.hostDirectory,
      workFingerprint: digest(work), configurationFingerprint: digest(bot), candidate,
      policyFingerprint: policy.fingerprint, artifacts,
    }));
    freeze(context);
    return { context, policy, evaluation, required: bot.artifacts };
  };
  const read = async (sessionId: string, receiptId: string): Promise<NativeWorkJudgmentReceipt> => {
    const catalog = await records.read({ sessionId: text.parse(sessionId) });
    const receipt = catalog?.receipts.find((entry) => entry.id === receiptId);
    if (!receipt) refuse('BOT_NATIVE_JUDGMENT_RECEIPT_REQUIRED');
    if (receipt.context.sessionId !== sessionId) refuse('BOT_WORK_SCOPE_MISMATCH');
    freeze(receipt);
    return receipt;
  };
  return Object.freeze({
    read,
    context: (sessionId: string): Promise<NativeWorkJudgmentContext> =>
      admission.withCurrent(text.parse(sessionId), async (current) => (await capture(sessionId, current)).context),
    async admit(input: string, requestedReview: string): Promise<NativeWorkJudgmentReceipt> {
      const sessionId = text.parse(input);
      const reviewId = text.parse(requestedReview);
      const key = { sessionId };
      return records.own(key, async () => {
        const captured = await admission.withCurrent(sessionId, (current) => capture(sessionId, current));
        const verified = resultSchema.parse(await admission.readVerifiedResult(reviewId, captured.context));
        if (verified.source.reviewId !== reviewId || verified.source.sessionId === sessionId
          || verified.contextDigest !== digest(captured.context)) refuse('BOT_NATIVE_JUDGMENT_SOURCE_MISMATCH');
        const output = parseBotStageOutput('judge', verified.output);
        const contents = {
          version: 1 as const, context: captured.context, source: verified.source, report: JSON.stringify(output),
          ...admitBotJudgment({ output, ...captured, snapshot: captured.context.candidate.snapshot }),
        };
        const receipt = receiptSchema.parse({ ...contents, id: `judgment_${digest(contents)}` });
        const catalog = await records.read(key) ?? { version: 1 as const, receipts: [] };
        const previous = catalog.receipts.find((entry) => entry.source.reviewId === reviewId);
        if (previous && previous.id !== receipt.id) refuse('BOT_NATIVE_JUDGMENT_CONFLICT');
        return admission.withCurrent(sessionId, async (current) => {
          const latest = await capture(sessionId, current);
          if (digest(latest.context) !== digest(captured.context)) refuse('BOT_NATIVE_JUDGMENT_CHANGED');
          if (!previous) await records.write(key, { ...catalog, receipts: [...catalog.receipts, receipt] });
          freeze(receipt);
          return receipt;
        });
      });
    },
    async revalidate(sessionId: string, receiptId: string): Promise<NativeWorkJudgmentReceipt> {
      const receipt = await read(sessionId, receiptId);
      return admission.withCurrent(sessionId, async (current) => {
        const captured = await capture(sessionId, current);
        if (digest(captured.context) !== digest(receipt.context)) refuse('BOT_NATIVE_JUDGMENT_CHANGED');
        const output = parseBotStageOutput('judge', receipt.report);
        const admitted = admitBotJudgment({ output, ...captured, snapshot: captured.context.candidate.snapshot });
        if (digest(admitted) !== digest({ judgment: receipt.judgment, requiresAnswer: receipt.requiresAnswer })) {
          refuse('BOT_NATIVE_JUDGMENT_CHANGED');
        }
        return receipt;
      });
    },
  });
}
