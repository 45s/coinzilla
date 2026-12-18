import type { CommentDraft, CommentSubmission, YouTubeAccount } from "../contracts"

export interface DraftInput {
  readonly accountId: string
  readonly videoUrl: string
  readonly body: string
}

export function connectedAccounts(accounts: readonly YouTubeAccount[]): readonly YouTubeAccount[] {
  return accounts.filter((account) => account.status === "connected")
}

export function accountsRequiringReauthorization(accounts: readonly YouTubeAccount[]): readonly YouTubeAccount[] {
  return accounts.filter((account) => account.status === "reauthorization_required")
}

export function latestSubmissionForDraft(
  submissions: readonly CommentSubmission[],
  draftId: string,
): CommentSubmission | null {
  return submissions
    .filter((submission) => submission.draftId === draftId)
    .sort((left, right) => right.attemptNumber - left.attemptNumber)[0] ?? null
}

export function canCreateDraft(input: {
  readonly accounts: readonly YouTubeAccount[]
  readonly selectedAccountId: string
  readonly videoUrl: string
  readonly body: string
  readonly saving: boolean
}): boolean {
  return !input.saving
    && input.selectedAccountId !== ""
    && input.accounts.some((account) => account.id === input.selectedAccountId && account.status === "connected")
    && input.videoUrl.trim() !== ""
    && input.body.trim() !== ""
    && input.body.trim().length <= 10_000
}

export function canEditDraft(
  draft: CommentDraft,
  submissions: readonly CommentSubmission[],
): boolean {
  const latest = latestSubmissionForDraft(submissions, draft.id)
  return (draft.status === "draft" || draft.status === "ready")
    && (!latest || latest.status === "failed")
}

export function canCancelDraft(
  draft: CommentDraft,
  submissions: readonly CommentSubmission[],
): boolean {
  return !latestSubmissionForDraft(submissions, draft.id)
    && (draft.status === "draft" || draft.status === "ready")
}

export function canSubmitDraft(input: {
  readonly draft: CommentDraft
  readonly accounts: readonly YouTubeAccount[]
  readonly submissions: readonly CommentSubmission[]
  readonly saving: boolean
}): boolean {
  const latest = latestSubmissionForDraft(input.submissions, input.draft.id)
  const assignedAccount = input.accounts.find((account) => account.id === input.draft.accountId)
  return input.draft.status === "ready"
    && assignedAccount?.status === "connected"
    && (!latest || latest.status === "failed")
    && !input.saving
}

export function accountLabel(account: YouTubeAccount): string {
  return account.email ?? account.displayName ?? account.id
}

export function statusLabel(status: string): string {
  return status.replaceAll("_", " ").toUpperCase()
}

export function normalizeDraftInput(input: DraftInput): DraftInput {
  return Object.freeze({
    accountId: input.accountId.trim(),
    videoUrl: input.videoUrl.trim(),
    body: input.body.trim(),
  })
}

export function validateDraftInput(input: DraftInput, accounts: readonly YouTubeAccount[]): DraftInput {
  const normalized = normalizeDraftInput(input)
  if (!normalized.accountId || !accounts.some((account) => account.id === normalized.accountId && account.status === "connected")) {
    throw new Error("Select a connected YouTube account.")
  }
  if (!normalized.videoUrl) throw new Error("A YouTube video URL is required.")
  if (!normalized.body || normalized.body.length > 10_000) {
    throw new Error("A comment must contain 1–10,000 non-whitespace characters.")
  }
  return normalized
}

export function validateGoogleAuthorizationUrl(value: string): string {
  const url = new URL(value)
  if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth") {
    throw new Error("The local service returned an invalid Google authorization URL.")
  }
  return url.toString()
}

export function validatePairingCode(value: string): string {
  const code = value.trim()
  if (code.length < 32 || code.length > 512) {
    throw new Error("Enter the one-time pairing code supplied by the local service operator.")
  }
  return code
}
