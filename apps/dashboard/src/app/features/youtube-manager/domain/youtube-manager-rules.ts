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

export function canPublishComment(input: {
  readonly accounts: readonly YouTubeAccount[]
  readonly selectedAccountId: string
  readonly videoUrl: string
  readonly body: string
}): boolean {
  return input.selectedAccountId !== ""
    && input.accounts.some((account) => account.id === input.selectedAccountId && account.status === "connected")
    && input.videoUrl.trim() !== ""
    && input.body.trim() !== ""
    && input.body.trim().length <= 10_000
}

export function canSubmitDraft(input: {
  readonly draft: CommentDraft
  readonly accounts: readonly YouTubeAccount[]
  readonly submissions: readonly CommentSubmission[]
}): boolean {
  const latest = latestSubmissionForDraft(input.submissions, input.draft.id)
  const assignedAccount = input.accounts.find((account) => account.id === input.draft.accountId)
  return input.draft.status === "ready"
    && assignedAccount?.status === "connected"
    && (!latest || latest.status === "failed")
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

export function validatePairingCode(value: string): string {
  const code = value.trim()
  if (code.length < 32 || code.length > 512) {
    throw new Error("Enter the one-time pairing code supplied by the local service operator.")
  }
  return code
}

export function publishedCommentForAccount(input: {
  readonly accountId: string
  readonly videoId: string
  readonly drafts: readonly CommentDraft[]
  readonly submissions: readonly CommentSubmission[]
}): { readonly draft: CommentDraft; readonly submission: CommentSubmission } | null {
  const matching = input.submissions
    .filter((submission) => submission.accountId === input.accountId
      && submission.status === "succeeded"
      && typeof submission.youtubeCommentId === "string"
      && submission.youtubeCommentId !== "")
    .map((submission) => ({
      submission,
      draft: input.drafts.find((draft) => draft.id === submission.draftId) ?? null,
    }))
    .filter((entry): entry is { readonly submission: CommentSubmission; readonly draft: CommentDraft } =>
      entry.draft !== null
      && entry.draft.accountId === input.accountId
      && entry.draft.videoId === input.videoId)
    .sort((left, right) => right.submission.createdAt.localeCompare(left.submission.createdAt)
      || right.submission.attemptNumber - left.submission.attemptNumber)
  return matching[0] ?? null
}

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
])

export function parseYouTubeVideoId(input: string): string | null {
  const match = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/i.exec(input.trim())
  if (!match) return null
  const hostname = match[1].toLowerCase()
  const pathname = match[2] ?? "/"
  const query = match[3] ?? ""
  if (!YOUTUBE_HOSTS.has(hostname)) return null

  const segments = pathname.split("/").filter(Boolean)
  const candidate = hostname === "youtu.be"
    ? segments[0]
    : pathname === "/watch"
      ? /(?:^|&)v=([A-Za-z0-9_-]{11})(?:&|$)/.exec(query)?.[1] ?? null
      : segments.length === 2 && ["shorts", "live", "embed", "v"].includes(segments[0])
        ? segments[1]
        : null
  return candidate && VIDEO_ID_PATTERN.test(candidate) ? candidate : null
}

export function latestSubmissionForAccountVideo(input: {
  readonly accountId: string
  readonly videoId: string
  readonly drafts: readonly CommentDraft[]
  readonly submissions: readonly CommentSubmission[]
}): CommentSubmission | null {
  const draftIds = new Set(input.drafts
    .filter((draft) => draft.accountId === input.accountId && draft.videoId === input.videoId)
    .map((draft) => draft.id))
  return input.submissions
    .filter((submission) => submission.accountId === input.accountId && draftIds.has(submission.draftId))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt)
      || right.attemptNumber - left.attemptNumber)[0] ?? null
}

export function canPublishAccountComment(input: {
  readonly accountId: string
  readonly videoId: string
  readonly body: string
  readonly accounts: readonly YouTubeAccount[]
  readonly drafts: readonly CommentDraft[]
  readonly submissions: readonly CommentSubmission[]
  readonly blockedAccountVideos?: readonly string[]
}): boolean {
  const key = `${input.accountId}:${input.videoId}`
  if (!input.accountId || !input.videoId || !input.body.trim()
    || input.body.trim().length > 10_000
    || input.blockedAccountVideos?.includes(key)) return false
  if (!input.accounts.some((account) => account.id === input.accountId && account.status === "connected")) {
    return false
  }
  const latest = latestSubmissionForAccountVideo(input)
  return !latest || latest.status === "failed"
}

export function reconcileUnresolvedAccountVideos(input: {
  readonly keys: readonly string[]
  readonly drafts: readonly CommentDraft[]
  readonly submissions: readonly CommentSubmission[]
}): readonly string[] {
  return input.keys.filter((key) => {
    const separator = key.lastIndexOf(":")
    const accountId = key.slice(0, separator)
    const videoId = key.slice(separator + 1)
    const latest = latestSubmissionForAccountVideo({
      accountId,
      videoId,
      drafts: input.drafts,
      submissions: input.submissions,
    })
    return Boolean(latest && latest.status !== "failed")
  })
}
