import type { GitHubMergedPullRequestsSnapshot, GitHubPullRequestsSnapshot } from '../contracts';
import type { GitHubPullRequest } from '../model';

export interface GitHubPullRequestsGateway {
  loadOpenPullRequests(): Promise<GitHubPullRequestsSnapshot>;
  loadMergedPullRequests(): Promise<GitHubMergedPullRequestsSnapshot>;
}

export interface GitHubPullRequestsDashboardRefresh {
  readonly openSnapshot: GitHubPullRequestsSnapshot;
  readonly mergedPullRequests: readonly GitHubPullRequest[] | null;
  readonly mergedError: string | null;
}

export async function refreshGitHubPullRequestsDashboard({
  gateway,
}: {
  readonly gateway: GitHubPullRequestsGateway;
}): Promise<GitHubPullRequestsDashboardRefresh> {
  const openSnapshot = await gateway.loadOpenPullRequests();
  try {
    const mergedSnapshot = await gateway.loadMergedPullRequests();
    return {
      openSnapshot,
      mergedPullRequests: mergedSnapshot.pullRequests.slice(0, 5),
      mergedError: null,
    };
  } catch (error) {
    return {
      openSnapshot,
      mergedPullRequests: null,
      mergedError: error instanceof Error ? error.message : 'Merged PR history unavailable.',
    };
  }
}

export interface GitHubPullRequestsDashboardRefresher {
  refresh(): Promise<GitHubPullRequestsDashboardRefresh>;
}

export function createGitHubPullRequestsDashboardRefresher(input: {
  readonly gateway: GitHubPullRequestsGateway;
}): GitHubPullRequestsDashboardRefresher {
  let inFlight: Promise<GitHubPullRequestsDashboardRefresh> | null = null;

  function refresh(): Promise<GitHubPullRequestsDashboardRefresh> {
    if (inFlight !== null) {
      return inFlight;
    }
    inFlight = refreshGitHubPullRequestsDashboard({ gateway: input.gateway })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return { refresh };
}
