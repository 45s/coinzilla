import type { GitHubPullRequest } from './model';

export interface GitHubMergedPullRequestsSnapshot {
  readonly pullRequests: readonly GitHubPullRequest[];
}

export interface GitHubPullRequestsSnapshot {
  readonly pullRequests: readonly GitHubPullRequest[];
  readonly rateLimitReset: string | null;
}

export interface GitHubHttpErrorLike {
  readonly status?: unknown;
  readonly headers?: {
    get(name: string): string | null;
  } | null;
}
