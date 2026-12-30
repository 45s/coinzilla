import { describe, expect, it } from "vitest";

import { refreshTokenHealth } from "./refresh-token-health";

const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;
const CREATED_AT = "2026-12-23T00:00:00.000Z";
const CREATED_MS = Date.parse(CREATED_AT);

describe("refreshTokenHealth", () => {
  it("shows a full green bar when the refresh credential was just created", () => {
    expect(refreshTokenHealth({ refreshTokenUpdatedAt: CREATED_AT, now: CREATED_MS }), "A newly issued refresh token must start with the full seven-day lifetime.")
      .toEqual({ remainingPercent: 100, color: "green" });
  });

  it("resets the lifetime only when the refresh credential itself is updated", () => {
    const updatedAt = "2026-12-26T00:00:00.000Z";
    const updatedMs = Date.parse(updatedAt);
    expect(refreshTokenHealth({ refreshTokenUpdatedAt: updatedAt, now: updatedMs }), "A newly replaced refresh token must restart the seven-day lifetime.")
      .toEqual({ remainingPercent: 100, color: "green" });
  });

  it("selects lime at 75 percent remaining while preserving proportional width", () => {
    expect(refreshTokenHealth({
      refreshTokenUpdatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.25,
    }), "At one quarter elapsed, the bar must retain 75 percent and use lime.").toEqual({ remainingPercent: 75, color: "lime" });
  });

  it("selects orange at 50 percent remaining", () => {
    expect(refreshTokenHealth({
      refreshTokenUpdatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.5,
    }), "At half the lifetime, the bar must retain 50 percent and use orange.").toEqual({ remainingPercent: 50, color: "orange" });
  });

  it("selects red at 25 percent remaining and stays empty after expiry", () => {
    expect(refreshTokenHealth({
      refreshTokenUpdatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.75,
    }), "At three quarters elapsed, the bar must retain 25 percent and use red.").toEqual({ remainingPercent: 25, color: "red" });
    expect(refreshTokenHealth({
      refreshTokenUpdatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS,
    }), "An expired refresh token must render an empty red bar.").toEqual({ remainingPercent: 0, color: "red" });
  });

  it("returns no indicator when the refresh credential timestamp is missing or invalid", () => {
    expect(refreshTokenHealth({ refreshTokenUpdatedAt: "invalid", now: CREATED_MS }), "An invalid persisted timestamp must not produce a misleading health indicator.")
      .toBeNull();
    expect(refreshTokenHealth({ refreshTokenUpdatedAt: null, now: CREATED_MS }), "An absent credential timestamp must not produce a misleading health indicator.")
      .toBeNull();
  });
});
