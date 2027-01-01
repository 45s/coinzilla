import { describe, expect, it, vi } from "vitest"

import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import { createYouTubeManagerUseCases, type YouTubeManagerApiPort } from "./youtube-manager-use-cases"

const account: YouTubeAccount = {
  id: "account-1",
  email: "owner@example.com",
  displayName: "Owner",
  youtubeChannelId: null,
  channelTitle: null,
  avatarUrl: null,
  status: "connected",
  scopes: [],
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
  refreshTokenUpdatedAt: "2026-12-18T00:00:00.000Z",
  disconnectedAt: null,
}

const draft: CommentDraft = {
  id: "draft-1",
  accountId: "account-1",
  videoId: "abcdefghijk",
  body: "one explicit comment",
  status: "ready",
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
}

const succeeded: CommentSubmission = {
  id: "submission-1",
  draftId: "draft-1",
  accountId: "account-1",
  submissionKey: "confirmation-key-0001",
  attemptNumber: 1,
  status: "succeeded",
  youtubeCommentId: "comment-1",
  errorCode: null,
  errorMessage: null,
  createdAt: "2026-12-18T00:00:00.000Z",
  completedAt: "2026-12-18T00:00:01.000Z",
}

function createApi() {
  const api: YouTubeManagerApiPort = {
    getSession: vi.fn().mockResolvedValue({ authenticated: true }),
    getVideoUrl: vi.fn().mockResolvedValue({ videoUrl: "", revision: 0 }),
    saveVideoUrl: vi.fn().mockImplementation(async ({ videoUrl, expectedRevision }) => ({ videoUrl, revision: expectedRevision + 1 })),
    logout: vi.fn().mockResolvedValue({ authenticated: false }),
    listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
    beginGoogleAuthorization: vi.fn().mockResolvedValue({
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque",
    }),
    disconnectAccount: vi.fn().mockResolvedValue({ disconnected: true }),
    listDrafts: vi.fn().mockResolvedValue({ drafts: [draft] }),
    createDraft: vi.fn().mockResolvedValue({ draft }),
    markDraftReady: vi.fn().mockResolvedValue({ draft }),
    cancelDraft: vi.fn().mockResolvedValue({ draft: { ...draft, status: "cancelled" as const } }),
    submitDraft: vi.fn().mockResolvedValue({ submission: succeeded }),
    listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
    updatePublishedComment: vi.fn().mockResolvedValue({ comment: { ...draft, body: "edited comment" } }),
  }
  return api
}

describe("YouTube Manager use cases", () => {
  it("loads and validates the shared selected video URL", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await expect(useCases.loadSharedVideoUrl(), "The use case must return the persisted URL and current revision.")
      .resolves.toEqual({ videoUrl: "", revision: 0 })
    vi.mocked(api.getVideoUrl).mockResolvedValue({
      videoUrl: "x".repeat(2049),
      revision: 0,
    })
    await expect(useCases.loadSharedVideoUrl(), "Malformed server settings must not enter component state.")
      .rejects.toThrow(/invalid shared video URL setting/)
  })

  it("rejects malformed shared URL writes before calling the API", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    expect(() => useCases.persistSharedVideoUrl(" padded "),
      "Whitespace must not be persisted as part of a selected URL.").toThrow()
    expect(() => useCases.persistSharedVideoUrl("x".repeat(2049)),
      "Oversized URLs must be rejected before reaching the Harvester API.").toThrow()
    expect(api.saveVideoUrl, "Invalid writes must be rejected before the API adapter is invoked.")
      .not.toHaveBeenCalled()
  })

  it("saves the selected URL using the revision loaded from Harvester", async () => {
    const api = createApi()
    vi.mocked(api.getVideoUrl).mockResolvedValue({
      videoUrl: "",
      revision: 3,
    })
    const useCases = createYouTubeManagerUseCases(api)
    await useCases.loadSharedVideoUrl()
    await expect(useCases.persistSharedVideoUrl("https://youtu.be/abcdefghijk"),
      "The application use case must persist the selected URL.")
      .resolves.toBeUndefined()
    expect(api.saveVideoUrl, "The adapter must receive the URL and current revision unchanged.")
      .toHaveBeenCalledWith({
        videoUrl: "https://youtu.be/abcdefghijk",
        expectedRevision: 3,
      })
  })

  it("reloads the server revision and retries a conflicting shared URL write", async () => {
    const api = createApi()
    vi.mocked(api.getVideoUrl)
      .mockResolvedValueOnce({ videoUrl: "", revision: 0 })
      .mockResolvedValueOnce({ videoUrl: "https://youtu.be/otherbrowser1", revision: 5 })
    vi.mocked(api.saveVideoUrl)
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ videoUrl: "https://youtu.be/abcdefghijk", revision: 6 })
    const useCases = createYouTubeManagerUseCases(api)
    await useCases.loadSharedVideoUrl()
    await useCases.persistSharedVideoUrl("https://youtu.be/abcdefghijk")
    expect(api.saveVideoUrl, "The initial write must use the revision loaded during initialization.")
      .toHaveBeenNthCalledWith(1, {
        videoUrl: "https://youtu.be/abcdefghijk",
        expectedRevision: 0,
      })
    expect(api.saveVideoUrl, "A conflict retry must use the latest revision read from Harvester.")
      .toHaveBeenNthCalledWith(2, {
        videoUrl: "https://youtu.be/abcdefghijk",
        expectedRevision: 5,
      })
  })

  it("coalesces queued URL edits so an obsolete value is not written after a newer one", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    const obsolete = useCases.persistSharedVideoUrl("https://youtu.be/obsolete0001")
    const latest = useCases.persistSharedVideoUrl("https://youtu.be/latest00001")
    await Promise.all([obsolete, latest])
    expect(api.saveVideoUrl, "Only the newest queued URL should be written when earlier edits have not started.")
      .toHaveBeenCalledOnce()
    expect(api.saveVideoUrl, "The obsolete queued URL must never overwrite the latest input.")
      .toHaveBeenCalledWith({
        videoUrl: "https://youtu.be/latest00001",
        expectedRevision: 0,
      })
  })

  it("loads owner-scoped workspace data through the API port", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await expect(useCases.loadDashboardData()).resolves.toEqual({
      accounts: [account],
      drafts: [draft],
      submissions: [],
    })
    expect(api.listAccounts).toHaveBeenCalledOnce()
    expect(api.listDrafts).toHaveBeenCalledOnce()
    expect(api.listSubmissions).toHaveBeenCalledOnce()
  })

  it("validates the Google authorization URL before navigating", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await expect(useCases.beginGoogleAuthorization()).resolves.toContain("https://accounts.google.com/")
    vi.mocked(api.beginGoogleAuthorization).mockResolvedValue({ authorizationUrl: "https://evil.example/" })
    await expect(useCases.beginGoogleAuthorization()).rejects.toThrow(/invalid Google authorization URL/)
  })

  it("rejects an unassigned account before creating a comment record", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)

    await expect(useCases.publishComment({
      input: {
        accountId: "another-account",
        videoUrl: "https://youtu.be/abcdefghijk",
        body: "one comment",
      },
      accounts: [account],
      submissionKey: "publish-key-0000",
    })).rejects.toThrow(/connected YouTube account/)

    expect(api.createDraft, "Invalid account ownership must be rejected before persistence.").not.toHaveBeenCalled()
  })

  it("orchestrates a direct publish through one internal record and one submission", async () => {
    const api = createApi()
    const newRecord = { ...draft, status: "draft" as const }
    vi.mocked(api.createDraft).mockResolvedValue({ draft: newRecord })
    const useCases = createYouTubeManagerUseCases(api)

    const result = await useCases.publishComment({
      input: {
        accountId: account.id,
        videoUrl: "https://youtu.be/abcdefghijk",
        body: " one comment ",
      },
      accounts: [account],
      submissionKey: "publish-key-0001",
    })

    expect(api.createDraft, "Validate and create one record.").toHaveBeenCalledWith({
      accountId: account.id,
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "one comment",
    })
    expect(api.markDraftReady, "Prepare without another UI action.").toHaveBeenCalledWith(newRecord.id)
    expect(api.submitDraft, "Submit once from the same click.").toHaveBeenCalledWith(newRecord.id, "publish-key-0001")
    expect(result, "Return the durable result.").toEqual({ ok: true, submission: succeeded })
  })

  it("returns the internal record identity when the submission response is uncertain", async () => {
    const api = createApi()
    const newRecord = { ...draft, status: "draft" as const }
    const cause = new Error("The submission response was interrupted.")
    vi.mocked(api.createDraft).mockResolvedValue({ draft: newRecord })
    vi.mocked(api.submitDraft).mockRejectedValue(cause)
    const useCases = createYouTubeManagerUseCases(api)

    const result = await useCases.publishComment({
      input: {
        accountId: account.id,
        videoUrl: "https://youtu.be/abcdefghijk",
        body: "one comment",
      },
      accounts: [account],
      submissionKey: "publish-key-0002",
    })

    expect(result, "Retain record ID for reconciliation.").toEqual({
      ok: false,
      submissionRecordId: newRecord.id,
      error: cause,
    })
    expect(api.submitDraft, "An uncertain result must not trigger an automatic second attempt.").toHaveBeenCalledOnce()
  })

  it("updates the exact existing successful comment without creating a new submission", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await useCases.updatePublishedComment("submission-1", "edited comment")
    expect(api.updatePublishedComment, "The selected prior submission is the only update target.")
      .toHaveBeenCalledWith("submission-1", "edited comment")
    expect(api.createDraft, "Editing must never create a replacement comment.")
      .not.toHaveBeenCalled()
    expect(api.submitDraft, "Editing must never submit a duplicate comment.")
      .not.toHaveBeenCalled()
  })

  it("delegates disconnect and logout without importing browser or Angular APIs", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await useCases.disconnectAccount("account-1")
    await useCases.logout()
    expect(api.disconnectAccount).toHaveBeenCalledWith("account-1")
    expect(api.logout).toHaveBeenCalledOnce()
  })
})
