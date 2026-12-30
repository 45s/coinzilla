import { describe, expect, it } from "vitest";

import { refreshTokenHealth } from "./refresh-token-health";

const WEEK_MS = 7 * 24 * 60 * 60 * 1_000;
const CREATED_AT = "2026-12-23T00:00:00.000Z";
const CREATED_MS = Date.parse(CREATED_AT);

describe("refreshTokenHealth", () => {
  it("shows a full green bar for a newly created refresh token", () => {
    expect(refreshTokenHealth({ createdAt: CREATED_AT, updatedAt: CREATED_AT, now: CREATED_MS }))
      .toEqual({ remainingPercent: 100, color: "green" });
  });

  it("uses the latest persisted account timestamp as the token age anchor", () => {
    const updatedAt = "2026-12-26T00:00:00.000Z";
    const updatedMs = Date.parse(updatedAt);
    expect(refreshTokenHealth({ createdAt: CREATED_AT, updatedAt, now: updatedMs }))
      .toEqual({ remainingPercent: 100, color: "green" });
  });

  it("selects lime at 75 percent remaining while preserving proportional width", () => {
    expect(refreshTokenHealth({
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.25,
    })).toEqual({ remainingPercent: 75, color: "lime" });
  });

  it("selects orange at 50 percent remaining", () => {
    expect(refreshTokenHealth({
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.5,
    })).toEqual({ remainingPercent: 50, color: "orange" });
  });

  it("selects red at 25 percent remaining and stays empty after expiry", () => {
    expect(refreshTokenHealth({
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS * 0.75,
    })).toEqual({ remainingPercent: 25, color: "red" });
    expect(refreshTokenHealth({
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      now: CREATED_MS + WEEK_MS,
    })).toEqual({ remainingPercent: 0, color: "red" });
  });

  it("returns no indicator when both timestamps are invalid", () => {
    expect(refreshTokenHealth({ createdAt: "invalid", updatedAt: "also-invalid", now: CREATED_MS }))
      .toBeNull();
  });
});
