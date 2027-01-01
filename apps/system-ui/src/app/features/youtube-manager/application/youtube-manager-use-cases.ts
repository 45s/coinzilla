import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import {
  canSubmitDraft,
  validateDraftInput,
  type DraftInput,
} from "../domain/youtube-manager-rules"

function isRevisionConflict(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "status" in error
    && error.status === 409
}


function validateGoogleAuthorizationUrl(value: string): string {
  const expectedPrefix = "https://accounts.google.com/o/oauth2/v2/auth"
  if (!/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth(?:\?|$)/.test(value)) {
    throw new Error("The local service returned an invalid Google authorization URL.")
  }
  return value
}

async function prepareCommentForSubmission({ api, draft, accounts }: {
  readonly api: YouTubeManagerApiPort
  readonly draft: CommentDraft
  readonly accounts: readonly YouTubeAccount[]
}): Promise<CommentDraft> {
  try {
    const assignedAccount = accounts.find((account) => account.id === draft.accountId);
    if (draft.status !== "draft" || assignedAccount?.status !== "connected") {
      throw new Error("Only a new record assigned to a connected account can be published.")
    }
    const preparedDraft = (await api.markDraftReady(draft.id)).draft
    if (!canSubmitDraft({ draft: preparedDraft, accounts, submissions: [] })) {
      throw new Error("The prepared comment is not eligible for submission.")
    }
    return preparedDraft
  } catch (cause) {
    try {
      await api.cancelDraft(draft.id)
    } catch (cleanupCause) {
      throw new AggregateError(
        [cause, cleanupCause],
        "YouTube Manager could not prepare the comment or clean up its internal record.",
        { cause },
      )
    }
    throw cause
  }
}

export interface SharedVideoUrlSetting {
  readonly videoUrl: string
  readonly revision: number
}

function validateSharedVideoUrlSetting(value: SharedVideoUrlSetting): SharedVideoUrlSetting {
  if (typeof value?.videoUrl !== "string" || value.videoUrl.length > 2_048
    || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new Error("The local service returned an invalid shared video URL setting.")
  }
  return Object.freeze({ videoUrl: value.videoUrl, revision: value.revision })
}

export interface YouTubeManagerApiPort {
  getVideoUrl(): Promise<SharedVideoUrlSetting>
  saveVideoUrl(input: { readonly videoUrl: string; readonly expectedRevision: number }): Promise<SharedVideoUrlSetting>
  getSession(): Promise<{ readonly authenticated: boolean }>
  logout(): Promise<unknown>
  listAccounts(): Promise<{ readonly accounts: readonly YouTubeAccount[] }>
  beginGoogleAuthorization(): Promise<{ readonly authorizationUrl: string }>
  disconnectAccount(accountId: string): Promise<unknown>
  listDrafts(): Promise<{ readonly drafts: readonly CommentDraft[] }>
  createDraft(input: DraftInput): Promise<{ readonly draft: CommentDraft }>
  markDraftReady(draftId: string): Promise<{ readonly draft: CommentDraft }>
  cancelDraft(draftId: string): Promise<{ readonly draft: CommentDraft }>
  submitDraft(draftId: string, submissionKey: string): Promise<{ readonly submission: CommentSubmission }>
  listSubmissions(): Promise<{ readonly submissions: readonly CommentSubmission[] }>
  updatePublishedComment(submissionId: string, body: string): Promise<{ readonly comment: CommentDraft }>
}

export function createYouTubeManagerUseCases(api: YouTubeManagerApiPort) {
  let sharedVideoUrlRevision = 0
  let sharedVideoUrlRequestVersion = 0
  let sharedVideoUrlWriteQueue: Promise<void> = Promise.resolve()

  return Object.freeze({
    async loadSharedVideoUrl() {
      const requestVersion = sharedVideoUrlRequestVersion
      const setting = validateSharedVideoUrlSetting(await api.getVideoUrl())
      if (requestVersion === sharedVideoUrlRequestVersion) {
        sharedVideoUrlRevision = setting.revision
      }
      return setting
    },

    persistSharedVideoUrl(videoUrl: string) {
      if (typeof videoUrl !== "string" || videoUrl.trim() !== videoUrl || videoUrl.length > 2_048) {
        throw new Error("A valid shared video URL is required.")
      }
      const requestVersion = ++sharedVideoUrlRequestVersion
      const operation = sharedVideoUrlWriteQueue.then(async () => {
        if (requestVersion !== sharedVideoUrlRequestVersion) {
          return
        }
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const saved = validateSharedVideoUrlSetting(await api.saveVideoUrl({
              videoUrl,
              expectedRevision: sharedVideoUrlRevision,
            }))
            sharedVideoUrlRevision = saved.revision
            return
          } catch (error) {
            if (!isRevisionConflict(error)) {
              throw error
            }
            const latest = validateSharedVideoUrlSetting(await api.getVideoUrl())
            sharedVideoUrlRevision = latest.revision
            if (requestVersion !== sharedVideoUrlRequestVersion) {
              return
            }
          }
        }
        throw new Error("The shared video URL kept changing in another browser. Try again.")
      })
      sharedVideoUrlWriteQueue = operation.catch(() => undefined)
      return operation
    },

    getSession() {
      return api.getSession()
    },

    async loadDashboardData() {
      const [accounts, drafts, submissions] = await Promise.all([
        api.listAccounts(),
        api.listDrafts(),
        api.listSubmissions(),
      ])
      return Object.freeze({
        accounts: accounts.accounts,
        drafts: drafts.drafts,
        submissions: submissions.submissions,
      })
    },

    async beginGoogleAuthorization() {
      const result = await api.beginGoogleAuthorization()
      return validateGoogleAuthorizationUrl(result.authorizationUrl)
    },

    disconnectAccount(accountId: string) {
      if (!accountId) throw new Error("A connected account must be selected.")
      return api.disconnectAccount(accountId)
    },

    async publishComment({ input, accounts, submissionKey }: {
      readonly input: DraftInput
      readonly accounts: readonly YouTubeAccount[]
      readonly submissionKey: string
    }) {
      const validatedInput = validateDraftInput(input, accounts)
      if (!submissionKey || submissionKey.length > 128) {
        throw new Error("A unique submission key is required for each public comment.")
      }
      const created = await api.createDraft(validatedInput)
      const preparedDraft = await prepareCommentForSubmission({
        api,
        draft: created.draft,
        accounts,
      })
      try {
        const response = await api.submitDraft(preparedDraft.id, submissionKey)
        return Object.freeze({ ok: true as const, submission: response.submission })
      } catch (error) {
        return Object.freeze({
          ok: false as const,
          submissionRecordId: preparedDraft.id,
          error,
        })
      }
    },

    updatePublishedComment(submissionId: string, body: string) {
      if (!submissionId || typeof body !== "string" || body.trim() === "" || body.trim().length > 10_000) {
        throw new Error("A published comment and a valid comment body are required.")
      }
      return api.updatePublishedComment(submissionId, body.trim())
    },

    logout() {
      return api.logout()
    },

  })
}
