import { z } from 'zod';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import type { ReadTransferProjectSettings } from '../agent-server/registered-transfer-project.js';
import { nativeAssociationSchema } from './production-worktree-contracts.js';
import type { NativeCheckoutBinding, NativeCheckoutOwner } from './production-worktree-contracts.js';
import type { NativeWorkReviewCandidateSource } from './native-work-review-candidate.js';
import { NATIVE_REVIEW_REPOSITORY_LIMITS, readNativeReviewBlob, readNativeReviewTree } from './native-work-review-repository-git.js';
import type { NativeReviewRepositoryLimits } from './native-work-review-repository-git.js';
import { refuseNativeReview as refuse } from './native-work-review-turn.js';
import { snapshotSchema } from './runtime/input-contracts.js';
import { sha, text } from './services/contracts.js';

const requestSchema = z.object({ sessionId: text, resultSha: sha }).strict().readonly();
const candidateSchema = z.object({ resultSha: sha, association: nativeAssociationSchema, snapshot: snapshotSchema }).strict();
const limit = (ceiling: number) => z.number().int().positive().max(ceiling).default(ceiling);
const limitsSchema = z.object({
  entries: limit(NATIVE_REVIEW_REPOSITORY_LIMITS.entries),
  manifestBytes: limit(NATIVE_REVIEW_REPOSITORY_LIMITS.manifestBytes),
  blobBytes: limit(NATIVE_REVIEW_REPOSITORY_LIMITS.blobBytes),
  totalBytes: limit(NATIVE_REVIEW_REPOSITORY_LIMITS.totalBytes),
  timeoutMs: limit(NATIVE_REVIEW_REPOSITORY_LIMITS.timeoutMs),
}).strict().readonly();
export type NativeWorkReviewRepositoryScope = {
  readonly sourceId: string; readonly sessionId: string; readonly resultSha: string;
  readonly association: Readonly<{ readonly spaceId: string;
    readonly source: Readonly<z.output<typeof nativeAssociationSchema>['source']> }>;
  readonly snapshotDigest: string;
};
type Options = {
  readonly candidateSource: Pick<NativeWorkReviewCandidateSource, 'id' | 'read'>;
  readonly checkouts: Pick<NativeCheckoutOwner, 'withRead'>;
  readonly admission: {
    readonly readSettings: ReadTransferProjectSettings;
    readonly assertCurrent: (scope: NativeWorkReviewRepositoryScope) => Promise<void>;
  };
  readonly limits?: Partial<NativeReviewRepositoryLimits>;
};

/** Private local content only. This owner admits no reviewer or execution backend. */
export function createNativeWorkReviewRepository(options: Options) {
  const sourceId = z.string().min(1).max(128).parse(options.candidateSource.id);
  const readSealedCandidate = options.candidateSource.read;
  const bounds = limitsSchema.parse(options.limits ?? {});
  const readScope = async (request: z.output<typeof requestSchema>): Promise<NativeWorkReviewRepositoryScope> => {
    const candidate = candidateSchema.parse(await readSealedCandidate(request));
    if (candidate.resultSha !== request.resultSha || candidate.snapshot.headSha !== request.resultSha
      || candidate.snapshot.fixSha !== request.resultSha || !candidate.snapshot.testSha
      || candidate.association.source.sessionId !== request.sessionId) refuse('BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH');
    return Object.freeze({
      sourceId, sessionId: request.sessionId, resultSha: request.resultSha,
      association: Object.freeze({ spaceId: candidate.association.spaceId, source: Object.freeze(candidate.association.source) }),
      snapshotDigest: digest(candidate.snapshot),
    });
  };
  return Object.freeze({
    capture: async (input: z.input<typeof requestSchema>) => {
      const request = requestSchema.parse(input);
      const scope = await readScope(request);
      const source = scope.association.source;
      const checkoutRequest = Object.freeze({
        project: Object.freeze({ id: source.projectId, path: source.projectDirectory }),
        owner: Object.freeze({ kind: 'native-session' as const, botId: source.botId, sessionId: request.sessionId }),
      });
      const admission = { readSettings: options.admission.readSettings,
        assertCurrent: async () => options.admission.assertCurrent(scope) };
      const assertSealed = async () => {
        if (digest(await readScope(request)) !== digest(scope)) refuse('BOT_NATIVE_REVIEW_CANDIDATE_MISMATCH');
      };
      const captured = await options.checkouts.withRead(checkoutRequest, admission, async (binding) => ({
        identity: digest(binding), ...await readNativeReviewTree(binding, scope.resultSha, bounds),
      }));
      const finish = async <Result>(value: Result): Promise<Result> => {
        await assertSealed();
        return options.checkouts.withRead(checkoutRequest, admission, async (binding) => {
          if (digest(binding) !== captured.identity) refuse('BOT_NATIVE_REVIEW_REPOSITORY_CHANGED');
          return value;
        });
      };
      const members = new Map(captured.entries.map((entry) => [entry.path, entry]));
      return finish(Object.freeze({
        kind: 'tracked-tree' as const, scope, treeSha: captured.treeSha,
        entries: captured.entries, totalBytes: captured.totalBytes,
        readBlob: async (inputPath: string): Promise<Buffer> => {
          const name = z.string().min(1).max(4096).parse(inputPath);
          const entry = members.get(name);
          if (!entry) refuse('BOT_NATIVE_REVIEW_REPOSITORY_PATH_REQUIRED');
          await assertSealed();
          const bytes = await options.checkouts.withRead(checkoutRequest, admission, async (binding: NativeCheckoutBinding) => {
            if (digest(binding) !== captured.identity) refuse('BOT_NATIVE_REVIEW_REPOSITORY_CHANGED');
            return readNativeReviewBlob(binding, entry, bounds);
          });
          return finish(bytes);
        },
      }));
    },
  });
}
