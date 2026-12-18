import { describe, expect, it } from "vitest"

import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import {
  accountLabel,
  accountsRequiringReauthorization,
  canCancelDraft,
  canCreateDraft,
  canEditDraft,
  canSubmitDraft,
  connectedAccounts,
  latestSubmissionForDraft,
  statusLabel,
  validateDraftInput,
  validateGoogleAuthorizationUrl,
  validatePairingCode,
} from "./youtube-manager-rules"

const connected: YouTubeAccount = {
  id: "account-1",
  email: "owner@example.com",
  displayName: "Owner",
  status: "connected",
  scopes: [],
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
  disconnectedAt: null,
}

const needsReauthorization: YouTubeAccount = { ...connected, id: "account-2", status: "reauthorization_required" }

const draft: CommentDraft = {
  id: "draft-1",
  accountId: "account-1",
  videoId: "abcdefghijk",
  body: "A single comment.",
  status: "ready",
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
}

function submission(status: CommentSubmission["status"], attemptNumber = 1): CommentSubmission {
  return {
    id: `submission-${attemptNumber}`,
    draftId: "draft-1",
    accountId: "account-1",
    submissionKey: `confirmation-key-${attemptNumber}`,
    attemptNumber,
    status,
    youtubeCommentId: status === "succeeded" ? "comment-1" : null,
    errorCode: status === "failed" ? "comments_disabled" : null,
    createdAt: "2026-12-18T00:00:00.000Z",
    completedAt: "2026-12-18T00:00:01.000Z",
  }
}

describe("YouTube Manager domain rules", () => {
  it("separates connected and reauthorization-required accounts", () => {
    expect(connectedAccounts([connected, needsReauthorization])).toEqual([connected])
    expect(accountsRequiringReauthorization([connected, needsReauthorization])).toEqual([needsReauthorization])
    expect(accountLabel(connected)).toBe("owner@example.com")
  })

  it("allows draft creation only with a connected assignment and bounded non-empty content", () => {
    const input = {
      accounts: [connected, needsReauthorization],
      selectedAccountId: "account-1",
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "comment",
    }
    expect(canCreateDraft(input)).toBe(true)
    expect(canCreateDraft({ ...input, selectedAccountId: "account-2" })).toBe(false)
    expect(canCreateDraft({ ...input, videoUrl: " " })).toBe(false)
    expect(canCreateDraft({ ...input, body: " ".repeat(3) })).toBe(false)
    expect(canCreateDraft({ ...input, body: "x".repeat(10_001) })).toBe(false)
    expect(validateDraftInput({ accountId: " account-1 ", videoUrl: " https://youtu.be/abcdefghijk ", body: " comment " }, [connected]))
      .toEqual({ accountId: "account-1", videoUrl: "https://youtu.be/abcdefghijk", body: "comment" })
    expect(() => validateDraftInput({ accountId: "account-2", videoUrl: "https://youtu.be/abcdefghijk", body: "comment" }, [needsReauthorization]))
      .toThrow(/connected YouTube account/)
  })

  it("locks edits, cancellation and resubmission according to durable attempt outcomes", () => {
    expect(canEditDraft(draft, [])).toBe(true)
    expect(canEditDraft(draft, [submission("failed")])).toBe(true)
    expect(canEditDraft(draft, [submission("pending")])).toBe(false)
    expect(canEditDraft(draft, [submission("unknown")])).toBe(false)
    expect(canEditDraft(draft, [submission("succeeded")])).toBe(false)
    expect(canCancelDraft(draft, [])).toBe(true)
    expect(canCancelDraft(draft, [submission("failed")])).toBe(false)
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [] })).toBe(true)
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [submission("failed")] })).toBe(true)
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [submission("unknown")] })).toBe(false)
    expect(canSubmitDraft({ draft, accounts: [needsReauthorization], submissions: [] })).toBe(false)
    expect(canSubmitDraft({ draft: { ...draft, status: "draft" }, accounts: [connected], submissions: [] })).toBe(false)
    expect(latestSubmissionForDraft([submission("failed", 1), submission("unknown", 2)], "draft-1")?.status).toBe("unknown")
  })

  it("validates Google authorization destinations and pairing-code bounds", () => {
    expect(validateGoogleAuthorizationUrl("https://accounts.google.com/o/oauth2/v2/auth?state=abc"))
      .toContain("accounts.google.com")
    expect(() => validateGoogleAuthorizationUrl("https://attacker.example/oauth")).toThrow(/invalid Google authorization URL/)
    expect(validatePairingCode("  pairing-code-that-is-at-least-32-characters  "))
      .toBe("pairing-code-that-is-at-least-32-characters")
    expect(() => validatePairingCode("short")).toThrow(/one-time pairing code/)
    expect(() => validatePairingCode("x".repeat(513))).toThrow(/one-time pairing code/)
    expect(statusLabel("reauthorization_required")).toBe("REAUTHORIZATION REQUIRED")
  })
})
