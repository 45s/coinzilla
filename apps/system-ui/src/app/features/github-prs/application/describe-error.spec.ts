import { describe, expect, it } from 'vitest';

import { describeGitHubPullRequestError } from './describe-error';

function createHttpError(
  status: number,
  headers: Readonly<Record<string, string>>,
): Error & { status: number; headers: { get(name: string): string | null } } {
  return Object.assign(new Error('HTTP request failed'), {
    status,
    headers: { get: (name: string) => headers[name] ?? null },
  });
}

describe('GitHub PR application error mapping', () => {
  it('preserves ordinary error messages without a rate-limit reset', () => {
    const result = describeGitHubPullRequestError(new Error('GitHub unavailable'), 1_000_000);

    expect(result.message, 'Ordinary API errors must retain their useful message.').toBe('GitHub unavailable');
    expect(result.rateLimitReset, 'Ordinary API errors must not fabricate a rate-limit reset.').toBeNull();
  });

  it('maps a numeric GitHub reset header to an ISO timestamp', () => {
    const result = describeGitHubPullRequestError(
      createHttpError(429, { 'X-RateLimit-Reset': '1800000000' }),
      1_000_000,
    );

    expect(result.message, 'Rate-limit errors must use the actionable GitHub rate-limit message.').toContain('rate limit reached');
    expect(result.rateLimitReset, 'The reset epoch must be converted to a canonical ISO timestamp.').toBe(
      new Date(1_800_000_000 * 1000).toISOString(),
    );
  });

  it('uses Retry-After when the reset epoch is unavailable', () => {
    const result = describeGitHubPullRequestError(
      createHttpError(403, { 'X-RateLimit-Remaining': '0', 'Retry-After': '60' }),
      1_000_000,
    );

    expect(result.rateLimitReset, 'Retry-After seconds must be applied to the injected current time.').toBe(
      new Date(1_060_000).toISOString(),
    );
  });

  it('reports an unknown reset for malformed rate-limit headers', () => {
    const result = describeGitHubPullRequestError(
      createHttpError(429, { 'X-RateLimit-Reset': 'invalid' }),
      1_000_000,
    );

    expect(result.rateLimitReset, 'Malformed reset metadata must not produce an invalid date.').toBe('unknown');
  });

  it('uses a stable fallback for non-Error failures', () => {
    const result = describeGitHubPullRequestError({ reason: 'unknown' }, 1_000_000);

    expect(result.message, 'Non-Error failures must produce a stable user-facing message.').toBe('GitHub data could not be loaded.');
  });
});
