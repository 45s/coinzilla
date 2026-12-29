import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"
import {
  canSubmitDraft,
  validateDraftInput,
  validatePairingCode,
  type DraftInput,
} from "../domain/youtube-manager-rules"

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

export interface YouTubeManagerApiPort {
  getSession(): Promise<{ readonly authenticated: boolean }>
  pair(pairingCode: string): Promise<unknown>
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
  return Object.freeze({
    getSession() {
      return api.getSession()
    },

    pair(pairingCode: string) {
      return api.pair(validatePairingCode(pairingCode))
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
