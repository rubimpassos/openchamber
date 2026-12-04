import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createNativeSession } from '../openchamber-sessions/native-creation.js';
import type { SessionClient } from '../openchamber-sessions/opencode-client-contract.js';
import { isAutoModel } from '../routing/defaults.js';
import { scanPermissions } from '../suggested-tasks/runtime.js';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import { createBotAdapterState } from './adapter-state.js';
import type { NativeWorkJudgmentAdmission, NativeWorkJudgmentContext } from './native-work-judgment.js';
import { captureNativeReviewCandidate, nativeReviewCandidateViewSchema } from './native-work-review-candidate.js';
import type { NativeWorkReviewCandidateSource } from './native-work-review-candidate.js';
import { NATIVE_REVIEW_OUTPUT_BYTES, NATIVE_REVIEW_RECORD_LIMIT, readNativeReviewTurn, refuseNativeReview, verifyNativeReviewSelection } from './native-work-review-turn.js';
import type { BotWorkSessionBinding } from './work-sessions.js';

const id = z.string().min(1).max(128);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const backendCapture = z.object({ id, spaceId: id, directory: z.string().min(1) }).strict();
const selectionSchema = z.object({
  model: z.object({ providerID: id, modelID: id }).strict(), agent: id,
  variant: id.optional(),
}).strict();
const reviewPrompt = (context: NativeWorkJudgmentContext | z.output<ReturnType<typeof z.json>>) =>
  `Review only the retained host-generated diff and supplied evidence for this ordinary software change. This is a bounded host-diff review without repository-context parity. All tools are disabled; the execution directory is not the reviewed tree. Return the judge JSON report with decision, reason and artifact verdicts, stating missing context when relevant.\n${JSON.stringify(context)}`;
const captureSchema = z.object({
  reviewId: id, rootSessionId: id, sessionId: id, promptId: id,
  afterIdleId: z.null(), backend: backendCapture, selection: selectionSchema,
  context: z.json(), contextDigest: fingerprint, prompt: z.string().max(256 * 1024),
  candidateView: nativeReviewCandidateViewSchema,
}).strict().refine((capture) => capture.sessionId !== capture.rootSessionId
  && capture.contextDigest === digest(capture.context) && capture.prompt === reviewPrompt(capture.context), 'Invalid review context capture');
const completionSchema = z.object({
  messageId: id, idleId: id, output: z.string().min(1),
}).strict().refine((result) => Buffer.byteLength(result.output) <= NATIVE_REVIEW_OUTPUT_BYTES);
const dispatchSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unknown') }).strict(),
  z.object({ status: z.literal('ready') }).strict(),
  z.object({ status: z.literal('completed'), result: completionSchema, digest: fingerprint }).strict(),
]);
const recordSchema = z.object({ version: z.literal(2), capture: captureSchema, dispatch: dispatchSchema }).strict()
  .refine((record) => Buffer.byteLength(JSON.stringify(record)) <= 1024 * 1024
    && (record.dispatch.status !== 'completed'
      || record.dispatch.digest === digest({ capture: record.capture, result: record.dispatch.result })), 'Invalid retained review receipt');
type Capture = z.output<typeof captureSchema>;

export type NativeWorkReviewBackend = {
  readonly capture: z.input<typeof backendCapture>;
  readonly selection: z.input<typeof selectionSchema>;
  readonly client: SessionClient;
  readonly assertCurrent: (context: NativeWorkJudgmentContext) => Promise<void>;
  readonly readWorkBinding: (sessionId: string) => Promise<BotWorkSessionBinding | null>;
};
type Options = {
  readonly dataDir: string; readonly backend: NativeWorkReviewBackend;
  readonly candidateSource: NativeWorkReviewCandidateSource;
};
const permissions = scanPermissions(false, []).filter((rule) => rule.effect === 'deny');
const nativeSession = z.object({
  id, parentID: z.null().optional(), location: z.object({ directory: z.string() }),
  permissions: z.array(z.object({ action: z.string(), resource: z.string(), effect: z.enum(['allow', 'ask', 'deny']) })),
}).passthrough();
function freeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  for (const child of Object.values(value)) freeze(child);
  Object.freeze(value);
}

export function createNativeWorkReview({ dataDir, backend, candidateSource }: Options) {
  const capturedBackend = backendCapture.parse(backend.capture);
  const selection = selectionSchema.parse(JSON.parse(JSON.stringify(backend.selection)));
  if (isAutoModel(selection.model)) refuseNativeReview('BOT_NATIVE_REVIEW_SELECTION_REQUIRED');
  const records = createBotAdapterState({ dataDir, name: 'native-work-review', schema: recordSchema });
  const keyFor = (reviewId: string) => ({ reviewId: id.parse(reviewId) });
  const admit = async (context: NativeWorkJudgmentContext, reviewer: string) => {
    await backend.assertCurrent(context);
    const root = await backend.readWorkBinding(context.sessionId);
    if (!root || root.role !== 'work' || digest(root) !== context.workFingerprint
      || reviewer === context.sessionId || await backend.readWorkBinding(reviewer)) refuseNativeReview('BOT_NATIVE_REVIEW_SOURCE_MISMATCH');
    if (capturedBackend.spaceId !== context.candidate.execution.spaceId
      || capturedBackend.directory !== context.candidate.execution.directory) refuseNativeReview('BOT_NATIVE_REVIEW_BACKEND_MISMATCH');
  };
  const match = (capture: Capture, reviewId: string, context: NativeWorkJudgmentContext) => {
    if (capture.reviewId !== reviewId || capture.rootSessionId !== context.sessionId || capture.contextDigest !== digest(context)
      || digest(capture.backend) !== digest(capturedBackend) || digest(capture.selection) !== digest(selection)
      || capture.candidateView.kind !== candidateSource.kind || capture.candidateView.sourceId !== candidateSource.id
      || capture.candidateView.headSha !== context.candidate.snapshot.headSha
      || capture.candidateView.baseSha !== context.candidate.snapshot.baseSha
      || capture.candidateView.snapshotDigest !== digest(context.candidate.snapshot)) {
      refuseNativeReview('BOT_NATIVE_REVIEW_CONTEXT_MISMATCH');
    }
  };
  const checkSession = async (capture: Capture) => {
    const session = nativeSession.parse(await backend.client.session.get({ sessionID: capture.sessionId }));
    if (session.id !== capture.sessionId || session.location.directory !== capturedBackend.directory
      || digest(session.permissions) !== digest(permissions)) refuseNativeReview('BOT_NATIVE_REVIEW_PERMISSIONS_CHANGED');
    return session;
  };
  const read = async (reviewId: string) => {
    const record = await records.read(keyFor(reviewId));
    if (!record || record.capture.reviewId !== reviewId) refuseNativeReview('BOT_NATIVE_REVIEW_REQUIRED');
    freeze(record);
    return record;
  };
  const start = async (reviewId: string, context: NativeWorkJudgmentContext) => {
    const detached = structuredClone(context);
    freeze(detached);
    const key = keyFor(reviewId);
    return records.own(key, async () => {
      const previous = await records.read(key);
      if (previous) { match(previous.capture, reviewId, detached); return read(reviewId); }
      const sessionId = `ses_${randomUUID().replaceAll('-', '')}`;
      await admit(detached, sessionId);
      const candidateView = await captureNativeReviewCandidate(candidateSource, detached);
      await admit(detached, sessionId);
      const capture = captureSchema.parse({
        reviewId, rootSessionId: detached.sessionId, sessionId, promptId: `msg_${randomUUID().replaceAll('-', '')}`,
        afterIdleId: null, backend: capturedBackend, selection, context: JSON.parse(JSON.stringify(detached)),
        contextDigest: digest(detached),
        candidateView,
        prompt: reviewPrompt(detached),
      });
      const session = {
        client: backend.client, directory: capturedBackend.directory, title: 'Independent software review',
        permissions: [...permissions], model: selection.model,
      };
      await createNativeSession({
        session: selection.variant ? { ...session, variant: selection.variant } : session,
        allocation: { sessionId, beforeCreate: async () => { await records.write(key, { version: 2, capture, dispatch: { status: 'unknown' } }); } },
        selection: { ...selection, variant: selection.variant },
        prompt: { prompt: capture.prompt, projectId: detached.projectId, initialMessageId: capture.promptId,
          goalInput: { ok: true, enabled: false, tokenBudget: null } },
      }, {
        onCreated: () => {},
        onSessionCreated: async (created) => {
          if (created.sessionId !== sessionId) refuseNativeReview('BOT_NATIVE_REVIEW_SOURCE_MISMATCH');
          await checkSession(capture);
        },
        dispatchPrompt: async () => {
          await admit(detached, sessionId);
          await backend.client.session.switchAgent({ sessionID: sessionId, agent: selection.agent });
          verifyNativeReviewSelection(await checkSession(capture), capture.selection);
          const page = await backend.client.message.list({ sessionID: sessionId, limit: NATIVE_REVIEW_RECORD_LIMIT, order: 'desc' });
          const history = z.object({ data: z.array(z.object({ type: z.enum(['model-switched', 'agent-switched']) })).max(NATIVE_REVIEW_RECORD_LIMIT) }).parse(page);
          if (history.data.length === NATIVE_REVIEW_RECORD_LIMIT) refuseNativeReview('BOT_NATIVE_REVIEW_INCOMPLETE');
          const response = await backend.client.session.prompt({ sessionID: sessionId, id: capture.promptId, text: capture.prompt });
          if (response.id !== capture.promptId) refuseNativeReview('BOT_NATIVE_REVIEW_DISPATCH_UNKNOWN');
          return { ...selection, variant: selection.variant, promptDispatched: true, dispatchedAsCommand: false };
        },
      });
      await records.write(key, { version: 2, capture, dispatch: { status: 'ready' } });
      return read(reviewId);
    });
  };
  const readVerifiedResult: NativeWorkJudgmentAdmission['readVerifiedResult'] = async (reviewId, context) => {
    const detached = structuredClone(context);
    freeze(detached);
    return records.own(keyFor(reviewId), async () => {
      const record = await read(reviewId);
      const { capture } = record;
      match(capture, reviewId, detached);
      await admit(detached, capture.sessionId);
      let result;
      switch (record.dispatch.status) {
        case 'unknown': return refuseNativeReview('BOT_NATIVE_REVIEW_DISPATCH_UNKNOWN');
        case 'completed': result = record.dispatch.result; break;
        case 'ready': {
          const verifiedView = await captureNativeReviewCandidate(candidateSource, detached);
          if (digest(verifiedView) !== digest(capture.candidateView)) refuseNativeReview('BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH');
          verifyNativeReviewSelection(await checkSession(capture), capture.selection);
          const active = z.record(z.string(), z.unknown()).parse(await backend.client.session.active());
          if (Object.hasOwn(active, capture.sessionId)) refuseNativeReview('BOT_NATIVE_REVIEW_INCOMPLETE');
          result = readNativeReviewTurn(await backend.client.message.list({
            sessionID: capture.sessionId, limit: NATIVE_REVIEW_RECORD_LIMIT, order: 'desc',
          }), { promptId: capture.promptId, prompt: capture.prompt, selection: capture.selection });
          await admit(detached, capture.sessionId);
          await records.write(keyFor(reviewId), { ...record, dispatch: { status: 'completed', result, digest: digest({ capture, result }) } });
          break;
        }
        default: record.dispatch satisfies never; return refuseNativeReview('BOT_NATIVE_REVIEW_REQUIRED');
      }
      return Object.freeze({ source: Object.freeze({ reviewId, sessionId: capture.sessionId, messageId: result.messageId }),
        contextDigest: capture.contextDigest, output: result.output });
    });
  };
  return Object.freeze({ start, read, readVerifiedResult });
}
