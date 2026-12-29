import { SystemCustomError } from "@coinzilla/utils"

const COMMENT_THREADS_ENDPOINT = "https://youtube.googleapis.com/youtube/v3/commentThreads"
const CHANNELS_ENDPOINT = "https://youtube.googleapis.com/youtube/v3/channels"
const REQUEST_TIMEOUT_MS = 15_000

export class YouTubeDataApiError extends SystemCustomError {
  constructor({ code, status = 0, outcome = "failed", operation = "insert-top-level-comment", message, providerReason, cause }) {
    super(message ?? "The YouTube API request could not be completed.", {
      code,
      context: {
        component: "youtube-manager",
        operation,
        status,
        outcome,
        ...(providerReason ? { providerReason } : {}),
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.status = status
    this.outcome = outcome
  }
}

function createChannelProfileRequest({ accessToken }) {
  if (typeof accessToken !== "string" || accessToken.trim() === "") {
    throw new TypeError("A Google access token is required to read the YouTube channel profile.")
  }
  const url = new URL(CHANNELS_ENDPOINT)
  url.searchParams.set("part", "snippet")
  url.searchParams.set("mine", "true")
  return new Request(url, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

function throwChannelProfileResponseError({ response }) {
  const code = response.status === 401 || response.status === 403
    ? "youtube_channel_profile_forbidden"
    : "youtube_channel_profile_unavailable"
  throw new YouTubeDataApiError({
    code,
    status: response.status,
    operation: "fetch-channel-profile",
    outcome: response.status >= 500 ? "unknown" : "failed",
  })
}

function selectChannelAvatarUrl(thumbnails) {
  const thumbnailUrls = [thumbnails.high?.url, thumbnails.medium?.url, thumbnails.default?.url]
  return thumbnailUrls.find((value) => typeof value === "string" && /^https:\/\//i.test(value)) ?? null
}

function mapChannelProfile({ payload, response }) {
  const channels = Array.isArray(payload?.items) ? payload.items : []
  if (channels.length === 0) {
    return null
  }
  const [channel] = channels
  if (channels.length !== 1 || typeof channel?.id !== "string" || channel.id === "") {
    throw new YouTubeDataApiError({
      code: "youtube_channel_profile_ambiguous",
      operation: "fetch-channel-profile",
      status: response.status,
    })
  }
  const thumbnails = channel.snippet?.thumbnails ?? {}
  const avatarUrl = selectChannelAvatarUrl(thumbnails)
  return Object.freeze({
    youtubeChannelId: channel.id,
    channelTitle: typeof channel.snippet?.title === "string" ? channel.snippet.title : null,
    avatarUrl,
  })
}

async function fetchMyChannelProfile({ fetchImpl, accessToken }) {
  let response
  try {
    response = await fetchImpl(createChannelProfileRequest({ accessToken }))
  } catch (cause) {
    throw new YouTubeDataApiError({
      code: "youtube_channel_profile_unavailable",
      operation: "fetch-channel-profile",
      outcome: "unknown",
      cause,
    })
  }
  const payload = await readResponsePayload({
    response,
    operation: "fetch-channel-profile",
  })
  if (!response.ok) {
    throwChannelProfileResponseError({ response })
  }
  return mapChannelProfile({
    payload,
    response,
  })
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
  const providerMessage = typeof payload?.error?.message === "string"
    ? payload.error.message.slice(0, 500)
    : "YouTube returned no diagnostic message."
  const providerReason = Array.isArray(payload?.error?.errors)
    ? payload.error.errors.map((item) => item?.reason).filter((value) => typeof value === "string").slice(0, 5).join(", ")
    : ""
  throw new YouTubeDataApiError({
    code,
    status: response.status,
    outcome: code === "youtube_outcome_unknown" ? "unknown" : "failed",
    operation: "insert-top-level-comment",
    message: `YouTube rejected comment publication (HTTP ${response.status}; ${code}). ${providerMessage}${providerReason ? ` Reason: ${providerReason}.` : ""}`,
    providerReason,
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

async function insertTopLevelComment({ fetchImpl, accessToken, videoId, commentText }) {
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
}

async function updateTopLevelComment({ fetchImpl, accessToken, commentId, commentText }) {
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
    const providerMessage = typeof payload?.error?.message === "string"
      ? payload.error.message.slice(0, 500)
      : "YouTube returned no diagnostic message."
    const providerReason = Array.isArray(payload?.error?.errors)
      ? payload.error.errors.map((item) => item?.reason).filter((value) => typeof value === "string").slice(0, 5).join(", ")
      : ""
    throw new YouTubeDataApiError({
      code: error,
      status: response.status,
      outcome: error === "youtube_outcome_unknown" ? "unknown" : "failed",
      operation: "update-top-level-comment",
      message: `YouTube rejected comment update (HTTP ${response.status}; ${error}). ${providerMessage}${providerReason ? ` Reason: ${providerReason}.` : ""}`,
      providerReason,
    })
  }
  return normalizeCommentUpdateResult({
    payload,
    response,
    expectedCommentId: commentId,
    expectedCommentText: commentText.trim(),
  })
}

/**
 * Minimal official YouTube Data API v3 adapter for single-comment operations.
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
    fetchMyChannelProfile: (input) => fetchMyChannelProfile({
      ...input,
      fetchImpl,
    }),
    insertTopLevelComment: (input) => insertTopLevelComment({
      ...input,
      fetchImpl,
    }),
    updateTopLevelComment: (input) => updateTopLevelComment({
      ...input,
      fetchImpl,
    }),
  })
}
