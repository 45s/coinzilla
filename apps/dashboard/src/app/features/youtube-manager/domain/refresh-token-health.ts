const REFRESH_TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000;

export type RefreshTokenHealthColor = "red" | "orange" | "lime" | "green";

export interface RefreshTokenHealth {
  readonly remainingPercent: number;
  readonly color: RefreshTokenHealthColor;
}

/** Estimates the seven-day Google Testing refresh-token lifetime. */
export function refreshTokenHealth(input: {
  readonly refreshTokenUpdatedAt: string | null;
  readonly now?: number;
}): RefreshTokenHealth | null {
  if (typeof input.refreshTokenUpdatedAt !== "string" || input.refreshTokenUpdatedAt.trim() === "") {
    return null;
  }
  const lastUpdatedAt = Date.parse(input.refreshTokenUpdatedAt);
  const now = input.now ?? Date.now();
  if (!Number.isFinite(lastUpdatedAt) || !Number.isFinite(now)) return null;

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
