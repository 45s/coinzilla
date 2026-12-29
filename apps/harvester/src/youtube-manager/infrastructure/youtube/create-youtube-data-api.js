import { SystemCustomError } from "@coinzilla/utils"

const COMMENT_THREADS_ENDPOINT = "https://youtube.googleapis.com/youtube/v3/commentThreads"
const REQUEST_TIMEOUT_MS = 15_000

export class YouTubeDataApiError extends SystemCustomError {
  constructor({ code, status = 0, outcome = "failed", operation = "insert-top-level-comment", cause }) {
    super("The YouTube API request could not be completed.", {
      code,
      context: {
        component: "youtube-manager",
        operation,
        status,
        outcome,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.status = status
    this.outcome = outcome
  }
}

function validateCommentInput({ accessToken, videoId, commentText }) {
  const validToken = typeof accessToken === "string" && accessToken !== ""
  const validVideo = typeof videoId === "string" && videoId !== ""
  const validComment = typeof commentText === "string"
    && commentText.trim() !== "" && commentText.trim().length <= 10_000
  if (!validToken || !validVideo || !validComment) {
    throw new TypeError("A valid access token, video ID and comment are required.")
  }
}

function createCommentRequest({ accessToken, videoId, commentText }) {
  const url = new URL(COMMENT_THREADS_ENDPOINT)
  url.searchParams.set("part", "snippet")
  return new Request(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      snippet: {
        videoId,
        topLevelComment: {
          snippet: { textOriginal: commentText.trim() },
        },
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}


function validateCommentUpdateInput({
        accessToken,
        commentId,
        commentText,
      }) {
  const validToken = typeof accessToken === "string" && accessToken !== ""
  const validCommentId = typeof commentId === "string" && commentId !== ""
  const validComment = typeof commentText === "string"
    && commentText.trim() !== "" && commentText.trim().length <= 10_000
  if (!validToken || !validCommentId || !validComment) {
    throw new TypeError("A valid access token, existing comment ID and comment text are required.")
  }
}

function createCommentUpdateRequest({
          accessToken,
          commentId,
          commentText,
        }) {
  const url = new URL("https://youtube.googleapis.com/youtube/v3/comments")
  url.searchParams.set("part", "snippet")
  return new Request(url, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      id: commentId,
      snippet: { textOriginal: commentText.trim() },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

function normalizeCommentUpdateResult({ payload, response, expectedCommentId, expectedCommentText }) {
  if (payload?.id !== expectedCommentId || payload?.snippet?.textOriginal !== expectedCommentText) {
    throw new YouTubeDataApiError({
      code: "youtube_update_response_incomplete",
      status: response.status,
      outcome: "unknown",
      operation: "update-top-level-comment",
    })
  }
  return Object.freeze({ commentId: payload.id })
}

function mapGoogleError({ payload, status }) {
  const reasons = Array.isArray(payload?.error?.errors)
    ? payload.error.errors.map((item) => item?.reason).filter((value) => typeof value === "string")
    : []
  const quotaReasons = ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"]
  const authReasons = ["authError", "insufficientPermissions"]
  const invalidReasons = ["commentTextTooLong", "invalidComment", "videoNotFound"]
  if (status === 429 || reasons.some((reason) => quotaReasons.includes(reason))) {return "quota_exceeded"}
  if (reasons.some((reason) => ["commentsDisabled", "disabledComments"].includes(reason))) {return "comments_disabled"}
  if (status === 401 || reasons.some((reason) => authReasons.includes(reason))) {return "reauthorization_required"}
  if (status === 400 || reasons.some((reason) => invalidReasons.includes(reason))) {return "youtube_request_rejected"}
  if (status === 403) {return "youtube_forbidden"}
  return "youtube_outcome_unknown"
}

function throwRejectedResponse({ payload, response }) {
  const code = mapGoogleError({ payload,
status: response.status })
  throw new YouTubeDataApiError({
    code,
    status: response.status,
    outcome: code === "youtube_outcome_unknown" ? "unknown" : "failed",
  })
}

async function readResponsePayload({ response, operation = "insert-top-level-comment" }) {
  try {
    return await response.json()
  } catch (cause) {
    const code = response.ok ? "youtube_response_invalid" : "youtube_outcome_unknown"
    throw new YouTubeDataApiError({
      code,
      status: response.status,
      outcome: "unknown",
      operation,
      cause,
    })
  }
}

function normalizeCommentResult({ payload, response }) {
  const commentId = payload?.snippet?.topLevelComment?.id
  if (typeof payload?.id !== "string" || payload.id === ""
    || typeof commentId !== "string" || commentId === "") {
    throw new YouTubeDataApiError({
      code: "youtube_response_incomplete",
      status: response.status,
      outcome: "unknown",
    })
  }
  return Object.freeze({
    threadId: payload.id,
    commentId,
  })
}

/**
 * Minimal official YouTube Data API v3 adapter for a single confirmed comment.
 * A network or server failure is explicitly ambiguous and must never be retried
 * automatically or represented as success.
 *
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createYoutubeDataApi({ fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetchImpl must be a function.")
  }

  return Object.freeze({
    async insertTopLevelComment({ accessToken, videoId, commentText }) {
      validateCommentInput({
        accessToken,
        videoId,
        commentText,
      })
      let response
      try {
        response = await fetchImpl(createCommentRequest({
          accessToken,
          videoId,
          commentText,
        }))
      } catch (cause) {
        throw new YouTubeDataApiError({
          code: "youtube_network_outcome_unknown",
          outcome: "unknown",
          cause,
        })
      }
      const payload = await readResponsePayload({
        response,
        operation: "insert-top-level-comment",
      })
      if (!response.ok) {
        throwRejectedResponse({
          payload,
          response,
        })
      }
      return normalizeCommentResult({
        payload,
        response,
      })
    },
    async updateTopLevelComment({ accessToken, commentId, commentText }) {
      validateCommentUpdateInput({
        accessToken,
        commentId,
        commentText,
      })
      let response
      try {
        response = await fetchImpl(createCommentUpdateRequest({
          accessToken,
          commentId,
          commentText,
        }))
      } catch (cause) {
        throw new YouTubeDataApiError({
          code: "youtube_update_network_outcome_unknown",
          outcome: "unknown",
          operation: "update-top-level-comment",
          cause,
        })
      }
      const payload = await readResponsePayload({
        response,
        operation: "update-top-level-comment",
      })
      if (!response.ok) {
        const error = mapGoogleError({
          payload,
          status: response.status,
        })
        throw new YouTubeDataApiError({
          code: error,
          status: response.status,
          outcome: error === "youtube_outcome_unknown" ? "unknown" : "failed",
          operation: "update-top-level-comment",
        })
      }
      return normalizeCommentUpdateResult({
        payload,
        response,
        expectedCommentId: commentId,
        expectedCommentText: commentText.trim(),
      })
    },
  })
}
