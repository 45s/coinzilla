export class CommentSubmissionUseCaseError extends Error {
  constructor({ code, message }) {
    super(message)
    this.name = "CommentSubmissionUseCaseError"
    this.code = code
  }
}

async function submitWithAccessToken({ submissions, youtubeApi, input, started, accessToken }) {
  const { ownerId } = input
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
    if (error?.code === "reauthorization_required") {
      await input.googleAccounts.markAccountReauthorizationRequired({
        ownerId,
        accountId: started.submission.accountId,
      })
    }
    return submissions.complete({
      ownerId,
      submissionId: started.submission.id,
      status: error?.outcome === "failed" ? "failed" : "unknown",
      errorCode: typeof error?.code === "string" ? error.code : "youtube_outcome_unknown",
    })
  }
}

async function confirmAndSubmit({ submissions, googleAccounts, youtubeApi, input }) {
  const { ownerId, draftId, submissionKey, confirmed } = input
  if (confirmed !== true) {
    throw new CommentSubmissionUseCaseError({
      code: "CONFIRMATION_REQUIRED",
      message: "Explicit confirmation is required for each comment.",
    })
  }
  const started = await submissions.begin({ ownerId,
draftId,
submissionKey })
  if (!started.created) {return started.submission}

  let accessToken
  try {
    const token = await googleAccounts.getAccessToken({
      ownerId,
      accountId: started.submission.accountId,
    })
    const { accessToken } = token
    return submitWithAccessToken({
      submissions,
      youtubeApi,
      input: { ...input, googleAccounts },
      started,
      accessToken,
    })
  } catch (error) {
    return submissions.complete({
      ownerId,
      submissionId: started.submission.id,
      status: "failed",
      errorCode: typeof error?.code === "string" ? error.code : "google_authorization_unavailable",
    })
  }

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
    if (error?.code === "reauthorization_required") {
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
    })
  }
}

/**
 * A single human confirmation creates one durable pending row before the
 * external mutation. Ambiguous outcomes remain unknown and are never retried.
 */
export function createCommentSubmissionUseCases({ submissions, googleAccounts, youtubeApi }) {
  if (!submissions || !googleAccounts || !youtubeApi) {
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
  })
}
