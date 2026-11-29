import type { GitHubHttpErrorLike } from '../contracts';

export interface GitHubPullRequestErrorDescription {
  readonly message: string;
  readonly rateLimitReset: string | null;
}

const RATE_LIMIT_MESSAGE = 'GitHub rate limit reached. Wait for the reset time before refreshing.';
const FALLBACK_MESSAGE = 'GitHub data could not be loaded.';

function readHeader(error: GitHubHttpErrorLike, name: string): string | null {
  return error.headers?.get(name) ?? null;
}

function toIsoTimestamp(milliseconds: number): string | null {
  if (!Number.isFinite(milliseconds)) {
    return null;
  }

  const timestamp = new Date(milliseconds).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function describeRateLimitReset(error: GitHubHttpErrorLike, now: number): string {
  const reset = readHeader(error, 'X-RateLimit-Reset');
  if (reset !== null) {
    if (/^\d+$/.test(reset)) {
      const timestamp = toIsoTimestamp(Number(reset) * 1000);
      if (timestamp !== null) {
        return timestamp;
      }
    }
    return 'unknown';
  }

  const retryAfter = readHeader(error, 'Retry-After');
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
    const timestamp = toIsoTimestamp(now + Number(retryAfter) * 1000);
    if (timestamp !== null) {
      return timestamp;
    }
  }

  return 'unknown';
}

export function describeGitHubPullRequestError(
  error: unknown,
  now = Date.now(),
): GitHubPullRequestErrorDescription {
  if (typeof error !== 'object' || error === null) {
    return { message: FALLBACK_MESSAGE, rateLimitReset: null };
  }

  const httpError = error as GitHubHttpErrorLike;
  const status = httpError.status;
  const retryAfter = readHeader(httpError, 'Retry-After');
  const remaining = readHeader(httpError, 'X-RateLimit-Remaining');
  const isRateLimited = status === 429 || retryAfter !== null
    || (status === 403 && remaining === '0');

  if (isRateLimited) {
    return {
      message: RATE_LIMIT_MESSAGE,
      rateLimitReset: describeRateLimitReset(httpError, now),
    };
  }

  const message = error instanceof Error ? error.message : FALLBACK_MESSAGE;
  return { message, rateLimitReset: null };
}
