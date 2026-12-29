import { describe, expect, it, vi } from "vitest"

import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import { createYouTubeManagerUseCases, type YouTubeManagerApiPort } from "./youtube-manager-use-cases"

const account: YouTubeAccount = {
  id: "account-1",
  email: "owner@example.com",
  displayName: "Owner",
  status: "connected",
  scopes: [],
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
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
    pair: vi.fn().mockResolvedValue({ authenticated: true }),
    logout: vi.fn().mockResolvedValue({ authenticated: false }),
    listAccounts: vi.fn().mockResolvedValue({ accounts: [account] }),
    beginGoogleAuthorization: vi.fn().mockResolvedValue({
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque",
    }),
    disconnectAccount: vi.fn().mockResolvedValue({ disconnected: true }),
    listDrafts: vi.fn().mockResolvedValue({ drafts: [draft] }),
    createDraft: vi.fn().mockResolvedValue({ draft }),
    updateDraft: vi.fn().mockResolvedValue({ draft }),
    markDraftReady: vi.fn().mockResolvedValue({ draft }),
    cancelDraft: vi.fn().mockResolvedValue({ draft: { ...draft, status: "cancelled" as const } }),
    submitDraft: vi.fn().mockResolvedValue({ submission: succeeded }),
    listSubmissions: vi.fn().mockResolvedValue({ submissions: [] }),
  }
  return api
}

describe("YouTube Manager use cases", () => {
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

  it("validates pairing and Google authorization before delegating", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    await useCases.pair("  pairing-code-that-is-at-least-32-characters  ")
    expect(api.pair).toHaveBeenCalledWith("pairing-code-that-is-at-least-32-characters")
    expect(() => useCases.pair("short")).toThrow(/one-time pairing code/)
    await expect(useCases.beginGoogleAuthorization()).resolves.toContain("https://accounts.google.com/")
    vi.mocked(api.beginGoogleAuthorization).mockResolvedValue({ authorizationUrl: "https://evil.example/" })
    await expect(useCases.beginGoogleAuthorization()).rejects.toThrow(/invalid Google authorization URL/)
  })

  it("validates account assignment and draft edit/prepare/cancel transitions", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    const input = { accountId: "account-1", videoUrl: "https://youtu.be/abcdefghijk", body: " comment " }
    await useCases.createDraft(input, [account])
    expect(api.createDraft).toHaveBeenCalledWith({
      accountId: "account-1",
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "comment",
    })
    expect(() => useCases.createDraft({ ...input, accountId: "other" }, [account])).toThrow(/connected YouTube account/)
    await useCases.updateDraft(draft, input, [account], [])
    expect(() => useCases.updateDraft(draft, input, [account], [succeeded])).toThrow(/can no longer be edited/)
    await useCases.prepareDraft({ ...draft, status: "draft" }, [account])
    expect(() => useCases.prepareDraft(draft, [account])).toThrow(/Only a draft/)
    await useCases.cancelDraft({ ...draft, status: "draft" }, [])
    expect(() => useCases.cancelDraft(draft, [succeeded])).toThrow(/can no longer be cancelled/)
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

    expect(api.createDraft, "The use case must validate and create one server-owned comment record.").toHaveBeenCalledWith({
      accountId: account.id,
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "one comment",
    })
    expect(api.markDraftReady, "The internal record must be prepared without a separate UI action.").toHaveBeenCalledWith(newRecord.id)
    expect(api.submitDraft, "The same click must result in one explicit server submission.").toHaveBeenCalledWith(newRecord.id, "publish-key-0001")
    expect(result, "The use case must return the durable submission result.").toEqual({ ok: true, submission: succeeded })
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

    expect(result, "An interrupted response must retain the record ID so the caller can reconcile instead of retrying.").toEqual({
      ok: false,
      submissionRecordId: newRecord.id,
      error: cause,
    })
    expect(api.submitDraft, "An uncertain result must not trigger an automatic second attempt.").toHaveBeenCalledOnce()
  })

  it("requires a new explicit confirmation for each eligible submission", async () => {
    const api = createApi()
    const useCases = createYouTubeManagerUseCases(api)
    const input = {
      draft,
      accounts: [account],
      submissions: [],
      confirmed: true,
      submissionKey: "confirmation-key-0002",
    }
    await useCases.submitDraft(input)
    expect(api.submitDraft).toHaveBeenCalledWith("draft-1", "confirmation-key-0002")
    expect(() => useCases.submitDraft({ ...input, confirmed: false })).toThrow(/explicit confirmation/)
    expect(() => useCases.submitDraft({ ...input, submissionKey: "" })).toThrow(/unique confirmation key/)
    expect(() => useCases.submitDraft({ ...input, submissions: [succeeded] })).toThrow(/not eligible/)
    expect(api.submitDraft).toHaveBeenCalledOnce()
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
