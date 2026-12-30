const REFRESH_TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000;

export type RefreshTokenHealthColor = "red" | "orange" | "lime" | "green";

export interface RefreshTokenHealth {
  readonly remainingPercent: number;
  readonly color: RefreshTokenHealthColor;
}

function parseTimestamp(value: string): number | null {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function latestCredentialTimestamp(createdAt: string, updatedAt: string): number | null {
  const created = parseTimestamp(createdAt);
  const updated = parseTimestamp(updatedAt);
  if (created === null) return updated;
  if (updated === null) return created;
  return Math.max(created, updated);
}

/** Estimates the seven-day Google Testing refresh-token lifetime. */
export function refreshTokenHealth(input: {
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly now?: number;
}): RefreshTokenHealth | null {
  const lastUpdatedAt = latestCredentialTimestamp(input.createdAt, input.updatedAt);
  const now = input.now ?? Date.now();
  if (lastUpdatedAt === null || !Number.isFinite(now)) return null;

  const remainingPercent = Math.max(
    0,
    Math.min(100, ((lastUpdatedAt + REFRESH_TOKEN_LIFETIME_MS - now) / REFRESH_TOKEN_LIFETIME_MS) * 100),
  );
  const color: RefreshTokenHealthColor = remainingPercent <= 25
    ? "red"
    : remainingPercent <= 50
      ? "orange"
      : remainingPercent <= 75
        ? "lime"
        : "green";

  return Object.freeze({ remainingPercent, color });
}
