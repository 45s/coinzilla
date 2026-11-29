import type { GitHubHttpErrorLike } from '../contracts';

export interface GitHubPullRequestErrorDescription {
  readonly message: string;
  readonly rateLimitReset: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpErrorLike(value: unknown): value is GitHubHttpErrorLike {
  if (!isRecord(value) || typeof value['status'] !== 'number' || !isRecord(value['headers'])) {
    return false;
  }
  return typeof value['headers']['get'] === 'function';
}

function readHeader(error: GitHubHttpErrorLike, name: string): string | null {
  try {
    const value = error.headers?.get(name) ?? null;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function toIsoTimestamp(timestamp: number): string | null {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function describeGitHubPullRequestError(
  error: unknown,
  now = Date.now(),
): GitHubPullRequestErrorDescription {
  if (!isHttpErrorLike(error)) {
    return {
      message: error instanceof Error ? error.message : 'GitHub data could not be loaded.',
      rateLimitReset: null,
    };
  }

  const retryAfter = readHeader(error, 'Retry-After');
  const remaining = readHeader(error, 'X-RateLimit-Remaining');
  const isRateLimited = error.status === 429
    || retryAfter !== null
    || (error.status === 403 && remaining === '0');
  if (!isRateLimited) {
    return {
      message: error instanceof Error ? error.message : 'GitHub data could not be loaded.',
      rateLimitReset: null,
    };
  }

  const reset = readHeader(error, 'X-RateLimit-Reset');
  if (reset && /^\d+$/.test(reset)) {
    const resetTimestamp = toIsoTimestamp(Number(reset) * 1000);
    return {
      message: 'GitHub rate limit reached. Wait for the reset time before refreshing.',
      rateLimitReset: resetTimestamp ?? 'unknown',
    };
  }

  if (retryAfter && /^\d+$/.test(retryAfter)) {
    const retryTimestamp = toIsoTimestamp(now + Number(retryAfter) * 1000);
    return {
      message: 'GitHub rate limit reached. Wait for the reset time before refreshing.',
      rateLimitReset: retryTimestamp ?? 'unknown',
    };
  }

  return {
    message: 'GitHub rate limit reached. Wait for the reset time before refreshing.',
    rateLimitReset: 'unknown',
  };
}
