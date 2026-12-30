import { SystemCustomError } from "@coinzilla/utils"

export class CommentSubmissionUseCaseError extends SystemCustomError {
  constructor({ code, message, cause, operation = "submit-comment" }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation,
      },
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

const SUBMISSION_FAILURE_MESSAGES = Object.freeze({
  reauthorization_required: "The assigned Google account must be reauthorized before another submission.",
  REAUTHORIZATION_REQUIRED: "The assigned Google account must be reauthorized before another submission.",
  google_authorization_unavailable: "Google could not issue an access token. Check the account connection and Google OAuth availability.",
  GOOGLE_TEMPORARILY_UNAVAILABLE: "Google could not issue an access token. Check the account connection and Google OAuth availability.",
  YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE: "The encryption key version required by this Google account is missing. Restore it in YOUTUBE_MANAGER_CREDENTIAL_KEYS before submitting.",
  YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED: "The stored Google credential could not be authenticated and decrypted. Verify the configured credential key ring.",
  REFRESH_CREDENTIAL_PERSISTENCE_FAILED: "Google rotated the account refresh credential, but Harvester could not securely save the replacement. Check the YouTube Manager database and encryption key ring.",
  quota_exceeded: "YouTube API quota or rate limits prevented this submission. Wait for the applicable quota window.",
  comments_disabled: "Comments are disabled for this video.",
  video_comment_restricted: "YouTube restricts commenting on this video. Review the video's comment restrictions; reconnecting the Google account will not resolve this.",
  youtube_request_rejected: "YouTube rejected the comment. Check the video and comment requirements.",
  youtube_forbidden: "YouTube rejected this comment operation with HTTP 403. The response does not establish an OAuth permission failure. Check the provider reason and video-level restrictions before changing account authorization.",
  youtube_network_outcome_unknown: "The YouTube request outcome is unknown. YouTube may have accepted the comment; do not retry this draft automatically.",
  youtube_outcome_unknown: "YouTube did not confirm whether the comment was accepted. Do not retry this draft automatically.",
  youtube_response_invalid: "YouTube returned an invalid response. The comment outcome cannot be confirmed; do not retry automatically.",
  youtube_response_incomplete: "YouTube returned an incomplete success response. The comment outcome cannot be confirmed; do not retry automatically.",
  youtube_update_network_outcome_unknown: "YouTube may have updated the existing comment, but did not confirm the result. "
    + "Retrying targets the same comment and cannot create a duplicate.",
  youtube_update_response_incomplete: "YouTube returned an incomplete update response. "
    + "Verify the existing comment before taking another action.",
})

function resolveBaseSubmissionFailureMessage(error) {
  if (typeof error?.code === "string" && Object.hasOwn(SUBMISSION_FAILURE_MESSAGES, error.code)) {
    return SUBMISSION_FAILURE_MESSAGES[error.code]
  }
  if (error?.outcome === "unknown") {
    return SUBMISSION_FAILURE_MESSAGES.youtube_outcome_unknown
  }
  return "The comment was not confirmed as posted. Review the Harvester diagnostic before taking another action."
}

function isSafeProviderErrorCode(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return true
  }
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value)
}

function resolveHttpStatusDiagnostic(context) {
  if (Number.isInteger(context?.status) && context.status >= 100 && context.status <= 599) {
    return `HTTP status: ${context.status}`
  }
  return null
}

function resolveOperationDiagnostic(context) {
  if (typeof context?.operation === "string" && /^[a-z0-9-]{1,80}$/i.test(context.operation)) {
    return `Operation: ${context.operation}`
  }
  return null
}

function resolveProviderErrorCodeDiagnostic(context) {
  if (isSafeProviderErrorCode(context?.providerCode)) {
    return `Provider code: ${context.providerCode}`
  }
  return null
}

function resolveProviderMessageDiagnostic(context) {
  if (typeof context?.providerMessage === "string" && context.providerMessage.trim()) {
    return `Provider message: ${context.providerMessage.slice(0, 500)}`
  }
  return null
}

function resolveProviderReasonDiagnostic(context) {
  if (typeof context?.providerReason === "string" && context.providerReason.trim()) {
    return `Provider reason: ${context.providerReason.slice(0, 400)}`
  }
  return null
}

function resolveYouTubeProviderSubmissionDiagnostics(context) {
  return [
    resolveHttpStatusDiagnostic(context),
    resolveOperationDiagnostic(context),
    resolveProviderErrorCodeDiagnostic(context),
    resolveProviderMessageDiagnostic(context),
    resolveProviderReasonDiagnostic(context),
  ].filter(Boolean)
}

function resolveSubmissionFailureMessage(error) {
  const message = resolveBaseSubmissionFailureMessage(error)
  const diagnostics = resolveYouTubeProviderSubmissionDiagnostics(error?.context)
  if (diagnostics.length === 0) {
    return message
  }
  return `${message} ${diagnostics.join(". ")}.`
}

async function submitWithAccessToken({
  submissions,
  googleAccounts,
  youtubeApi,
  ownerId,
  started,
  accessToken,
}) {
  try {
    const result = await youtubeApi.insertTopLevelComment({
      accessToken,
      videoId: started.videoId,
      commentText: started.commentText,
    })
    return submissions.complete({
      ownerId,
      submissionId: started.submission.id,
      status: "succeeded",
      youtubeCommentId: result.commentId,
    })
  } catch (error) {
    if (["reauthorization_required", "REAUTHORIZATION_REQUIRED"].includes(error?.code)) {
      await googleAccounts.markAccountReauthorizationRequired({
        ownerId,
        accountId: started.submission.accountId,
      })
    }
    return submissions.complete({
      ownerId,
      submissionId: started.submission.id,
      status: error?.outcome === "failed" ? "failed" : "unknown",
      errorCode: typeof error?.code === "string" ? error.code : "youtube_outcome_unknown",
      errorMessage: resolveSubmissionFailureMessage(error),
    })
  }
}

/**
 * A single Publish action creates one durable pending row before insertion.
 * Ambiguous outcomes remain unknown and are never automatically retried.
 */
async function confirmAndSubmit({ submissions, googleAccounts, youtubeApi, input }) {
  const { ownerId, draftId, submissionKey, confirmed } = input
  if (confirmed !== true) {
    throw new CommentSubmissionUseCaseError({
      code: "CONFIRMATION_REQUIRED",
      message: "Explicit confirmation is required for each comment.",
    })
  }
  const started = await submissions.begin({
    ownerId,
    draftId,
    submissionKey,
  })
  if (!started.created) {
    return started.submission
  }

  let token
  try {
    token = await googleAccounts.getAccessToken({
      ownerId,
      accountId: started.submission.accountId,
    })
  } catch (error) {
    return submissions.complete({
      ownerId,
      submissionId: started.submission.id,
      status: "failed",
      errorCode: typeof error?.code === "string" ? error.code : "google_authorization_unavailable",
      errorMessage: resolveSubmissionFailureMessage(error),
    })
  }
  const { accessToken } = token
  return submitWithAccessToken({
    submissions,
    googleAccounts,
    youtubeApi,
    ownerId,
    started,
    accessToken,
  })
}

function normalizePublishedCommentBody(body) {
  if (typeof body !== "string" || body.trim() === "" || body.trim().length > 10_000) {
    throw new CommentSubmissionUseCaseError({
      code: "INVALID_COMMENT",
      operation: "update-published-comment",
      message: "A comment must contain 1–10,000 non-whitespace characters.",
    })
  }
  return body.trim()
}

async function loadEditablePublishedComment({ submissions, drafts, ownerId, submissionId }) {
  const submission = await submissions.get({
    ownerId,
    submissionId,
  })
  if (!submission || submission.status !== "succeeded"
    || typeof submission.youtubeCommentId !== "string" || submission.youtubeCommentId === "") {
    throw new CommentSubmissionUseCaseError({
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
      operation: "update-published-comment",
      message: "Only a previously successful YouTube comment can be edited.",
    })
  }
  const draft = await drafts.get({
    ownerId,
    draftId: submission.draftId,
  })
  if (!draft || draft.accountId !== submission.accountId) {
    throw new CommentSubmissionUseCaseError({
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
      operation: "update-published-comment",
      message: "The published YouTube comment does not belong to this account.",
    })
  }
  return {
    submission,
    draft,
  }
}

async function markAccountForReauthorizationIfRequired({ googleAccounts, ownerId, accountId, error }) {
  if (["reauthorization_required", "REAUTHORIZATION_REQUIRED"].includes(error?.code)) {
    await googleAccounts.markAccountReauthorizationRequired({
      ownerId,
      accountId,
    })
  }
}

async function getPublishedCommentAccessToken({ googleAccounts, ownerId, accountId }) {
  try {
    return await googleAccounts.getAccessToken({
      ownerId,
      accountId,
    })
  } catch (error) {
    await markAccountForReauthorizationIfRequired({
      googleAccounts,
      ownerId,
      accountId,
      error,
    })
    throw error
  }
}

async function updateRemotePublishedComment({
  googleAccounts,
  youtubeApi,
  ownerId,
  accountId,
  accessToken,
  commentId,
  commentText,
}) {
  try {
    await youtubeApi.updateTopLevelComment({
      accessToken,
      commentId,
      commentText,
    })
  } catch (error) {
    await markAccountForReauthorizationIfRequired({
      googleAccounts,
      ownerId,
      accountId,
      error,
    })
    throw error
  }
}

/**
 * Update a known successful comment by its persisted YouTube comment ID.
 * The current local body changes only after YouTube confirms the same ID and text.
 */
async function updatePublishedComment({ submissions, drafts, googleAccounts, youtubeApi, input }) {
  const { ownerId, submissionId } = input
  const commentText = normalizePublishedCommentBody(input.body)
  const { submission, draft } = await loadEditablePublishedComment({
    submissions,
    drafts,
    ownerId,
    submissionId,
  })
  const token = await getPublishedCommentAccessToken({
    googleAccounts,
    ownerId,
    accountId: submission.accountId,
  })
  await updateRemotePublishedComment({
    googleAccounts,
    youtubeApi,
    ownerId,
    accountId: submission.accountId,
    accessToken: token.accessToken,
    commentId: submission.youtubeCommentId,
    commentText,
  })
  return drafts.updatePublishedComment({
    ownerId,
    draftId: draft.id,
    submissionId,
    body: commentText,
  })
}

export function createCommentSubmissionUseCases({ submissions, drafts, googleAccounts, youtubeApi }) {
  if (!submissions || !drafts || !googleAccounts || !youtubeApi) {
    throw new TypeError("Comment submission dependencies are required.")
  }
  return Object.freeze({
    confirmAndSubmit: (input) => confirmAndSubmit({
      submissions,
      googleAccounts,
      youtubeApi,
      input,
    }),
    listHistory: (input) => submissions.list(input),
    updatePublishedComment: (input) => updatePublishedComment({
      submissions,
      drafts,
      googleAccounts,
      youtubeApi,
      input,
    }),
  })
}
