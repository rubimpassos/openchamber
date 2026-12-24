import type {
  ChangeRequestContext,
  ChangeRequestRevision,
  ChangeRequestSubmitRequirement,
  ChangeRequestVoteLabel,
  CISummary,
  MergeBypass,
  PullRequestStack,
} from '../source-control/types';
import type { RepositoryReferenceCommit, RepositoryReferenceReviewer, RepositoryReferenceReviewerState } from './repositoryReferenceTypes';
import type { RepositoryReferenceComment } from './repositoryReferenceTypes';
import type { RepositoryReferenceReview } from '../source-control/reviewSummary';
import type { ChangeRequestMergeOptions } from './types';

export type RepositoryReferenceDetail = {
  number: number;
  body?: string;
  viewerCanUpdate?: boolean;
  writeAccess?: boolean;
  branchWriteAccess?: boolean;
  threadsUnavailable?: boolean;
  assignees?: RepositoryReferenceReviewer[];
  comments: RepositoryReferenceComment[];
  commentTotal: number;
  pull: {
    reviewDecision: 'approved' | 'changes_requested' | 'review_required' | null;
    reviewers: RepositoryReferenceReviewer[];
    reviewerStates?: RepositoryReferenceReviewerState[];
    reviews?: RepositoryReferenceReview[];
    canDismissReviews?: boolean;
    additions: number;
    deletions: number;
    changedFiles: number;
    checks?: CISummary | null;
    commits: RepositoryReferenceCommit[];
    commitTotal: number | null;
    stack?: PullRequestStack | null;
    mergeBypass?: MergeBypass;
    voteLabels?: ChangeRequestVoteLabel[];
    submitRequirements?: ChangeRequestSubmitRequirement[];
    revisions?: ChangeRequestRevision[];
    /** An open GitHub PR's: how its repository lets it merge. Absent when the host could not say. */
    mergeOptions?: ChangeRequestMergeOptions;
  } | null;
  references?: ChangeRequestContext['references'];
  discussion?: { canComment: boolean; canClose: boolean; canReopen: boolean };
};
