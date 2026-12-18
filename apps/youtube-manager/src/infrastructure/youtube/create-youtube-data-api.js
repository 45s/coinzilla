const COMMENT_THREADS_ENDPOINT = "https://youtube.googleapis.com/youtube/v3/commentThreads"
const REQUEST_TIMEOUT_MS = 15_000

export class YouTubeDataApiError extends Error {
  constructor({ code, status = 0, outcome = "failed" }) {
    super("The YouTube API request could not be completed.")
    this.name = "YouTubeDataApiError"
    this.code = code
    this.status = status
    this.outcome = outcome
  }
}

function mapGoogleError(payload, status) {
  const reasons = Array.isArray(payload?.error?.errors)
    ? payload.error.errors.map((item) => item?.reason).filter((value) => typeof value === "string")
    : []
  if (reasons.some((reason) => ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].includes(reason)) || status === 429) return "quota_exceeded"
  if (reasons.some((reason) => ["commentsDisabled", "disabledComments"].includes(reason))) return "comments_disabled"
  if (status === 401 || reasons.some((reason) => ["authError", "insufficientPermissions"].includes(reason))) return "reauthorization_required"
  if (status === 403) return "youtube_forbidden"
  if (status === 400 || reasons.some((reason) => ["commentTextTooLong", "invalidComment", "videoNotFound"].includes(reason))) return "youtube_request_rejected"
  return "youtube_outcome_unknown"
}

/**
 * Minimal official YouTube Data API v3 adapter for a single confirmed comment.
 * A network or server failure is explicitly ambiguous and must never be retried
 * automatically or represented as success.
 *
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createYoutubeDataApi({ fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.")

  return Object.freeze({
    async insertTopLevelComment({ accessToken, videoId, commentText }) {
      if (typeof accessToken !== "string" || accessToken === ""
        || typeof videoId !== "string" || videoId === ""
        || typeof commentText !== "string" || commentText.trim() === ""
        || commentText.trim().length > 10_000) {
        throw new TypeError("A valid access token, video ID and comment are required.")
      }
      let response
      try {
        const url = new URL(COMMENT_THREADS_ENDPOINT)
        url.searchParams.set("part", "snippet")
        response = await fetchImpl(url, {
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
      } catch {
        throw new YouTubeDataApiError({
          code: "youtube_network_outcome_unknown",
          outcome: "unknown",
        })
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        if (!response.ok) {
          throw new YouTubeDataApiError({
            code: "youtube_outcome_unknown",
            status: response.status,
            outcome: "unknown",
          })
        }
        throw new YouTubeDataApiError({
          code: "youtube_response_invalid",
          status: response.status,
          outcome: "unknown",
        })
      }
      if (!response.ok) {
        const code = mapGoogleError(payload, response.status)
        throw new YouTubeDataApiError({
          code,
          status: response.status,
          outcome: code === "youtube_outcome_unknown" ? "unknown" : "failed",
        })
      }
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
    },
  })
}
