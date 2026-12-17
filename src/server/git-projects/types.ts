import type { GhComment, GhIssue as SharedIssue, GhIssueDetail, GhLabel, GhPull as SharedPull, GhPullDetail, GhReviewComment } from '../../shared/protocol.js';

export type { GhComment, GhIssueDetail, GhLabel, GhPullDetail, GhReviewComment };

export interface GitProjectConfig {
  id: string;
  name?: string;
  url: string;
  color?: string;
  provider?: 'github' | 'gitlab';
  token?: string;
  issues?: boolean;
  pulls?: boolean;
}

/** An issue as the multi-repo fetchers shape it: the office's own issue, plus the project's badge color. */
export interface GhIssue extends SharedIssue {
  color?: string;
}

/** A pull request as the multi-repo fetchers shape it: the office's own PR, plus the project's badge color. */
export interface GhPull extends SharedPull {
  color?: string;
}
