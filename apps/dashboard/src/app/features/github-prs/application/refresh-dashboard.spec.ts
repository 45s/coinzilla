import { describe, expect, it, vi } from 'vitest';

import {
  createGitHubPullRequestsDashboardRefresher,
  refreshGitHubPullRequestsDashboard,
  type GitHubPullRequestsGateway,
} from './refresh-dashboard';
import type { GitHubPullRequest } from '../model';
import type { GitHubPullRequestsSnapshot } from '../contracts';

function createPullRequest(number: number): GitHubPullRequest {
  const sha = String(number).padStart(40, 'a');
  return {
    repository: '45s/coinzilla',
    number,
    title: 'Pull request ' + number,
    headBranch: 'feature/' + number,
    mergedAt: null,
    htmlUrl: 'https://github.com/45s/coinzilla/pull/' + number,
    isDraft: false,
    headSha: sha,
    lastCommit: { status: 'unavailable', sha, committerDate: null },
  };
}

const openSnapshot: GitHubPullRequestsSnapshot = {
  pullRequests: [createPullRequest(101)],
  rateLimitReset: null,
};

describe('GitHub PR dashboard refresh application', () => {
  it('loads open and merged snapshots and limits merged history to five entries', async () => {
    const mergedPullRequests = Array.from({ length: 7 }, (_, index) => createPullRequest(index + 1));
    const gateway: GitHubPullRequestsGateway = {
      loadOpenPullRequests: vi.fn().mockResolvedValue(openSnapshot),
      loadMergedPullRequests: vi.fn().mockResolvedValue({ pullRequests: mergedPullRequests }),
    };

    const result = await refreshGitHubPullRequestsDashboard({ gateway });
    expect(result.openSnapshot, 'The refresh result must retain the complete open PR snapshot.').toBe(openSnapshot);
    expect(result.mergedPullRequests, 'The dashboard must expose only the five newest merged PR entries.').toEqual(
      mergedPullRequests.slice(0, 5),
    );
    expect(result.mergedError, 'A successful merged-history request must not expose an error.').toBeNull();
  });

  it('preserves the open snapshot and reports merged-history failure independently', async () => {
    const gateway: GitHubPullRequestsGateway = {
      loadOpenPullRequests: vi.fn().mockResolvedValue(openSnapshot),
      loadMergedPullRequests: vi.fn().mockRejectedValue(new Error('Merged history unavailable')),
    };

    const result = await refreshGitHubPullRequestsDashboard({ gateway });
    expect(result.openSnapshot, 'A merged-history failure must not discard the successful open PR snapshot.').toBe(openSnapshot);
    expect(result.mergedPullRequests, 'A failed merged-history request must signal the component to preserve its prior list.').toBeNull();
    expect(result.mergedError, 'The merged-history failure must be surfaced independently.').toBe('Merged history unavailable');
  });

  it('does not request merged history when the open PR request fails', async () => {
    const loadMergedPullRequests = vi.fn().mockResolvedValue({ pullRequests: [] });
    const gateway: GitHubPullRequestsGateway = {
      loadOpenPullRequests: vi.fn().mockRejectedValue(new Error('Open PR request failed')),
      loadMergedPullRequests,
    };

    await expect(
      refreshGitHubPullRequestsDashboard({ gateway }),
      'An open PR request failure must reject the refresh application.',
    ).rejects.toThrow('Open PR request failed');
    expect(loadMergedPullRequests, 'Merged history must not be requested after the primary open PR request fails.').not.toHaveBeenCalled();
  });
});

describe('GitHub PR dashboard refresh concurrency policy', () => {
  it('shares one in-flight refresh and allows a new refresh after completion', async () => {
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const gateway: GitHubPullRequestsGateway = {
      loadOpenPullRequests: vi.fn(async () => {
        await gate;
        return openSnapshot;
      }),
      loadMergedPullRequests: vi.fn().mockResolvedValue({ pullRequests: [] }),
    };
    const refresher = createGitHubPullRequestsDashboardRefresher({ gateway });

    const first = refresher.refresh();
    const second = refresher.refresh();
    expect(second).toBe(first);
    expect(gateway.loadOpenPullRequests).toHaveBeenCalledOnce();
    releaseGate?.();
    await first;

    await refresher.refresh();
    expect(gateway.loadOpenPullRequests).toHaveBeenCalledTimes(2);
  });

  it('releases the in-flight lock after failure so the user can retry', async () => {
    const gateway: GitHubPullRequestsGateway = {
      loadOpenPullRequests: vi.fn()
        .mockRejectedValueOnce(new Error('Temporary failure'))
        .mockResolvedValue(openSnapshot),
      loadMergedPullRequests: vi.fn().mockResolvedValue({ pullRequests: [] }),
    };
    const refresher = createGitHubPullRequestsDashboardRefresher({ gateway });

    await expect(refresher.refresh()).rejects.toThrow('Temporary failure');
    await expect(refresher.refresh()).resolves.toMatchObject({ openSnapshot });
    expect(gateway.loadOpenPullRequests).toHaveBeenCalledTimes(2);
  });
});
