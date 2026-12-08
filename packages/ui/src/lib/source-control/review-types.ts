import type {
  MergeMethod,
  ReviewCommentSide,
  SourceControlExistingMutationTarget,
  SourceControlMutationContext,
  SourceControlUser,
} from './types';

export type ReviewerStateValue = 'pending' | 'approved' | 'changes_requested' | 'commented' | 'dismissed';

export interface ChangeRequestReviewerState {
  user: SourceControlUser;
  state: ReviewerStateValue;
}

export interface MergeChangeRequestInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  method: MergeMethod;
  cancel?: boolean;
  /**
   * GitHub only, on a base branch with a merge queue: `queue` joins it once
   * the requirements pass, `direct` bypasses it and merges now.
   */
  action?: 'queue' | 'direct';
}

export interface ReviewPerson {
  login: string;
  avatarUrl?: string;
}

export interface ReviewDraftComment {
  id: string;
  path: string;
  side: ReviewCommentSide;
  line: number | null;
  startLine: number | null;
  body: string;
  author: ReviewPerson | null;
}

export interface ReviewThreadComment {
  id: string;
  body: string;
  createdAt: string;
  url: string;
  author: ReviewPerson | null;
}

export interface ReviewThread {
  id: string;
  path: string;
  side: ReviewCommentSide;
  line: number | null;
  startLine: number | null;
  resolved: boolean;
  outdated?: boolean;
  canReply: boolean;
  canResolve: boolean;
  comments: ReviewThreadComment[];
}

export interface ChangeRequestReviewState {
  viewerIsAuthor: boolean;
  headSha: string;
  draft: { id: string; body: string; comments: ReviewDraftComment[] } | null;
  threads: ReviewThread[];
  truncated: boolean;
}
