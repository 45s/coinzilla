import { describe, expect, it } from "vitest"

import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import {
  accountLabel,
  accountsRequiringReauthorization,
  canPublishComment,
  canSubmitDraft,
  connectedAccounts,
  latestSubmissionForDraft,
  publishedCommentForAccount,
  parseYouTubeVideoId,
  statusLabel,
  validateDraftInput,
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
    errorMessage: status === "failed" ? "Comments are disabled for this video." : null,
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

  it("allows publishing only with a connected account and bounded non-empty content", () => {
    const input = {
      accounts: [connected, needsReauthorization],
      selectedAccountId: "account-1",
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "comment",
    }
    expect(canPublishComment(input)).toBe(true)
    expect(canPublishComment({ ...input, selectedAccountId: "account-2" })).toBe(false)
    expect(canPublishComment({ ...input, videoUrl: " " })).toBe(false)
    expect(canPublishComment({ ...input, body: " ".repeat(3) })).toBe(false)
    expect(canPublishComment({ ...input, body: "x".repeat(10_001) })).toBe(false)
    expect(validateDraftInput({ accountId: " account-1 ", videoUrl: " https://youtu.be/abcdefghijk ", body: " comment " }, [connected]))
      .toEqual({ accountId: "account-1", videoUrl: "https://youtu.be/abcdefghijk", body: "comment" })
    expect(() => validateDraftInput({ accountId: "account-2", videoUrl: "https://youtu.be/abcdefghijk", body: "comment" }, [needsReauthorization]))
      .toThrow(/connected YouTube account/)
  })

  it("allows submission only when the selected account and durable outcome are eligible", () => {
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [] })).toBe(true)
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [submission("failed")] })).toBe(true)
    expect(canSubmitDraft({ draft, accounts: [connected], submissions: [submission("unknown")] })).toBe(false)
    expect(canSubmitDraft({ draft, accounts: [needsReauthorization], submissions: [] })).toBe(false)
    expect(canSubmitDraft({ draft: { ...draft, status: "draft" }, accounts: [connected], submissions: [] })).toBe(false)
    expect(latestSubmissionForDraft([submission("failed", 1), submission("unknown", 2)], "draft-1")?.status).toBe("unknown")
  })

  it("finds only the latest successful comment for the exact account and video", () => {
    const olderDraft: CommentDraft = { ...draft, id: "draft-old", body: "older comment" }
    const newerDraft: CommentDraft = { ...draft, id: "draft-new", body: "latest comment" }
    const successful = (draftId: string, id: string, createdAt: string): CommentSubmission => ({
      ...submission("succeeded"),
      id,
      draftId,
      youtubeCommentId: `youtube-${id}`,
      createdAt,
    })
    const match = publishedCommentForAccount({
      accountId: "account-1",
      videoId: "abcdefghijk",
      drafts: [olderDraft, newerDraft],
      submissions: [
        successful("draft-old", "old", "2026-12-18T00:00:00.000Z"),
        successful("draft-new", "new", "2026-12-19T00:00:00.000Z"),
        submission("unknown", 3),
      ],
    })
    expect(match?.draft.body, "The editor must load the newest successful comment body.")
      .toBe("latest comment")
    expect(match?.submission.youtubeCommentId, "Update must retain the exact YouTube comment identity.")
      .toBe("youtube-new")
    expect(publishedCommentForAccount({
      accountId: "account-2",
      videoId: "abcdefghijk",
      drafts: [newerDraft],
      submissions: [successful("draft-new", "new", "2026-12-19T00:00:00.000Z")],
    }), "A different account must not inherit another account's comment.")
      .toBeNull()
    expect(publishedCommentForAccount({
      accountId: "account-1",
      videoId: "different-video",
      drafts: [newerDraft],
      submissions: [successful("draft-new", "new", "2026-12-19T00:00:00.000Z")],
    }), "A different video must not inherit a previous comment.")
      .toBeNull()
  })

  it("parses only supported HTTPS YouTube video URLs", () => {
    expect(parseYouTubeVideoId("https://youtu.be/abcdefghijk"), "Short links resolve to the exact video.")
      .toBe("abcdefghijk")
    expect(parseYouTubeVideoId("https://www.youtube.com/watch?v=abcdefghijk"), "Watch URLs resolve to the exact video.")
      .toBe("abcdefghijk")
    expect(parseYouTubeVideoId("https://www.youtube.com/shorts/abcdefghijk"), "Shorts URLs resolve to the exact video.")
      .toBe("abcdefghijk")
    expect(
      parseYouTubeVideoId("https://attacker.example/watch?v=abcdefghijk"),
      "Non-YouTube URLs must not match prior comments.",
    ).toBeNull()
    expect(parseYouTubeVideoId("https://youtu.be/invalid"), "Malformed video IDs must not match prior comments.")
      .toBeNull()
  })

  it("validates pairing-code bounds", () => {
    expect(validatePairingCode("  pairing-code-that-is-at-least-32-characters  "))
      .toBe("pairing-code-that-is-at-least-32-characters")
    expect(() => validatePairingCode("short")).toThrow(/one-time pairing code/)
    expect(() => validatePairingCode("x".repeat(513))).toThrow(/one-time pairing code/)
    expect(statusLabel("reauthorization_required")).toBe("REAUTHORIZATION REQUIRED")
  })
})
