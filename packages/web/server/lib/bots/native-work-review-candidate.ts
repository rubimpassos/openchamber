import { z } from 'zod';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import type { NativeWorkJudgmentContext } from './native-work-judgment.js';
import { refuseNativeReview } from './native-work-review-turn.js';
import { nativeAssociationSchema } from './production-worktree-contracts.js';
import { snapshotSchema } from './runtime/input-contracts.js';
import { sha } from './services/contracts.js';

export const NATIVE_REVIEW_DIFF_BYTES = 64 * 1024;
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeReviewCandidateViewSchema = z.object({
  kind: z.literal('host-diff'), sourceId: z.string().min(1).max(128),
  headSha: sha, baseSha: sha, snapshotDigest: fingerprint,
}).strict();
const sealedCandidateSchema = z.object({
  resultSha: sha, association: nativeAssociationSchema, snapshot: snapshotSchema,
}).strict();

export type NativeWorkReviewCandidateSource = {
  readonly kind: 'host-diff';
  readonly id: string;
  readonly read: (request: { readonly sessionId: string; readonly resultSha: string }) =>
    Promise<Pick<NativeWorkJudgmentContext['candidate'], 'resultSha' | 'association' | 'snapshot'>>;
};

export async function captureNativeReviewCandidate(source: NativeWorkReviewCandidateSource, context: NativeWorkJudgmentContext) {
  const sealed = sealedCandidateSchema.parse(await source.read({
    sessionId: context.sessionId, resultSha: context.candidate.resultSha,
  }));
  if (sealed.resultSha !== context.candidate.resultSha || sealed.snapshot.headSha !== sealed.resultSha
    || digest(sealed.association) !== digest(context.candidate.association)
    || digest(sealed.snapshot) !== digest(context.candidate.snapshot)) {
    refuseNativeReview('BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH');
  }
  if (Buffer.byteLength(sealed.snapshot.diff) > NATIVE_REVIEW_DIFF_BYTES) refuseNativeReview('BOT_NATIVE_REVIEW_DIFF_TOO_LARGE');
  return nativeReviewCandidateViewSchema.parse({
    kind: source.kind, sourceId: source.id, headSha: sealed.snapshot.headSha,
    baseSha: sealed.snapshot.baseSha, snapshotDigest: digest(sealed.snapshot),
  });
}
