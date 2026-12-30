import assert from "node:assert/strict"
import test from "node:test"
import { createYoutubeDataApi, YouTubeDataApiError } from "./create-youtube-data-api.js"

test("inserts exactly one top-level video comment through the official API", async () => {
  let request
  const api = createYoutubeDataApi({
    fetchImpl: async (incomingRequest) => {
      request = incomingRequest
      return new Response(JSON.stringify({
        id: "thread-id",
        snippet: { topLevelComment: { id: "comment-id" } },
      }), { status: 200 })
    },
  })
  assert.deepEqual(await api.insertTopLevelComment({
    accessToken: "ephemeral-access-token",
    videoId: "video-id",
    commentText: "  one explicitly confirmed comment  ",
  }), {
    threadId: "thread-id",
    commentId: "comment-id",
  }, "A successful API response must expose the YouTube thread and comment identifiers.")
  assert.equal(request.url, "https://youtube.googleapis.com/youtube/v3/commentThreads?part=snippet", "The adapter must use the official commentThreads endpoint.")
  assert.equal(request.method, "POST", "A top-level comment must be inserted with POST.")
  assert.equal(request.headers.get("authorization"), "Bearer ephemeral-access-token", "The access token must be sent only as a bearer header.")
  assert.deepEqual(JSON.parse(await request.clone().text()), {
    snippet: {
      videoId: "video-id",
      topLevelComment: { snippet: { textOriginal: "one explicitly confirmed comment" } },
    },
  }, "The request must contain exactly the caller-confirmed top-level comment.")
})

test("maps definite YouTube rejections without treating them as success", async () => {
  for (const [reason, expected] of [
    ["quotaExceeded", "quota_exceeded"],
    ["commentsDisabled", "comments_disabled"],
    ["authError", "reauthorization_required"],
    ["forbidden", "youtube_forbidden"],
  ]) {
    const api = createYoutubeDataApi({
      fetchImpl: async () => new Response(JSON.stringify({
        error: { errors: [{ reason }] },
      }), { status: 403 }),
    })
    await assert.rejects(
      api.insertTopLevelComment({
        accessToken: "token",
        videoId: "video",
        commentText: "comment",
      }),
      (error) => error instanceof YouTubeDataApiError
        && error.code === expected
        && error.outcome === "failed",
    )
  }
})

test("marks network, server and incomplete-success outcomes unknown", async () => {
  const networkFailure = new Error("private network failure")
  const networkWithCause = createYoutubeDataApi({
    fetchImpl: async () => {
      throw networkFailure
    },
  })
  await assert.rejects(
    networkWithCause.insertTopLevelComment({ accessToken: "token",
videoId: "video",
commentText: "comment" }),
    (error) => error instanceof YouTubeDataApiError
      && error.code === "youtube_network_outcome_unknown"
      && error.outcome === "unknown"
      && error.cause === networkFailure,
  )

  const serverError = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "internal" } }), { status: 500 }),
  })
  await assert.rejects(
    serverError.insertTopLevelComment({ accessToken: "token",
videoId: "video",
commentText: "comment" }),
    (error) => error.code === "youtube_outcome_unknown" && error.outcome === "unknown",
  )

  const incomplete = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({ id: "thread-only" }), { status: 200 }),
  })
  await assert.rejects(
    incomplete.insertTopLevelComment({ accessToken: "token",
videoId: "video",
commentText: "comment" }),
    (error) => error.code === "youtube_response_incomplete" && error.outcome === "unknown",
  )
})

test("rejects invalid comment requests before network access", async () => {
  let called = false
  const api = createYoutubeDataApi({
    fetchImpl: async () => {
      called = true
      return new Response(null, { status: 200 })
    },
  })
  for (const input of [
    { accessToken: "",
videoId: "video",
commentText: "comment" },
    { accessToken: "token",
videoId: "",
commentText: "comment" },
    { accessToken: "token",
videoId: "video",
commentText: "   " },
    { accessToken: "token",
videoId: "video",
commentText: "x".repeat(10_001) },
  ]) {
    await assert.rejects(api.insertTopLevelComment(input), TypeError)
  }
  assert.equal(called, false)
})

test("classifies quota, authorization and validation reasons from YouTube responses", async () => {
  for (const [status, reason, expected] of [
    [429, "rateLimitExceeded", "quota_exceeded"],
    [403, "userRateLimitExceeded", "quota_exceeded"],
    [403, "insufficientPermissions", "reauthorization_required"],
    [403, "commentTextTooLong", "youtube_request_rejected"],
    [404, "videoNotFound", "youtube_request_rejected"],
  ]) {
    const api = createYoutubeDataApi({
      fetchImpl: async () => new Response(JSON.stringify({
        error: { errors: [{ reason }] },
      }), { status }),
    })
    await assert.rejects(
      api.insertTopLevelComment({ accessToken: "token",
videoId: "video",
commentText: "comment" }),
      (error) => error instanceof YouTubeDataApiError
        && error.code === expected
        && error.outcome === "failed",
    )
  }
})


test("updates only the supplied existing top-level YouTube comment", async () => {
  let request
  const api = createYoutubeDataApi({
    fetchImpl: async (incomingRequest) => {
      request = incomingRequest
      return new Response(JSON.stringify({
        id: "youtube-comment-1",
        snippet: { textOriginal: "updated comment body" },
      }), { status: 200 })
    },
  })

  const result = await api.updateTopLevelComment({
    accessToken: "ephemeral-access-token",
    commentId: "youtube-comment-1",
    commentText: "  updated comment body  ",
  })

  assert.deepEqual(result, { commentId: "youtube-comment-1" }, "An update must identify the exact existing YouTube comment.")
  assert.equal(request.url, "https://youtube.googleapis.com/youtube/v3/comments?part=snippet", "Editing must use comments.update, not commentThreads.insert.")
  assert.equal(request.method, "PUT", "YouTube comments.update must use PUT.")
  assert.equal(request.headers.get("authorization"), "Bearer ephemeral-access-token", "The linked account token must authorize the edit.")
  assert.deepEqual(JSON.parse(await request.clone().text()), {
    id: "youtube-comment-1",
    snippet: { textOriginal: "updated comment body" },
  }, "The update must change only the selected comment text.")
})


test("does not confirm an edit when YouTube returns a different comment body", async () => {
  const api = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({
      id: "youtube-comment-1",
      snippet: { textOriginal: "old comment body" },
    }), { status: 200 }),
  })

  await assert.rejects(
    api.updateTopLevelComment({
      accessToken: "ephemeral-access-token",
      commentId: "youtube-comment-1",
      commentText: "requested new body",
    }),
    (error) => error.code === "youtube_update_response_incomplete"
      && error.outcome === "unknown",
    "A successful HTTP response must not persist an edit unless YouTube confirms the requested text for the exact comment.",
  )
})

test("reads the authenticated YouTube channel profile and selects its highest available HTTPS thumbnail", async () => {
  let request
  const api = createYoutubeDataApi({ fetchImpl: async (incoming) => {
    request = incoming
    return new Response(JSON.stringify({
      items: [{
        id: "channel-123",
        snippet: {
          title: "My Channel",
          thumbnails: {
            medium: { url: "https://yt3.example/medium.jpg" },
            default: { url: "https://yt3.example/default.jpg" },
          },
        },
      }],
    }), { status: 200 })
  } })
  assert.deepEqual(await api.fetchMyChannelProfile({ accessToken: "short-lived-access-token" }), {
    youtubeChannelId: "channel-123",
    channelTitle: "My Channel",
    avatarUrl: "https://yt3.example/medium.jpg",
  }, "The API adapter must return channel identity and the best available channel avatar without persisting credentials.")
  assert.equal(request.url, "https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true", "Profile lookup must target the authenticated YouTube channel, not Google account search.")
  assert.equal(request.method, "GET", "Channel profile lookup must be read-only.")
  assert.equal(request.headers.get("authorization"), "Bearer short-lived-access-token", "The ephemeral access token must be sent only in the authorization header.")
})

test("returns no channel profile when YouTube has not assigned a channel", async () => {
  const api = createYoutubeDataApi({ fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }) })
  assert.equal(await api.fetchMyChannelProfile({ accessToken: "token" }), null, "An empty channel response must remain an explicit missing profile, not fabricated identity data.")
})


test("preserves YouTube HTTP and provider diagnostics for forbidden comment requests", async () => {
  const api = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({
      error: {
        code: 403,
        message: "The caller does not have permission to comment on this video.",
        errors: [{
          domain: "youtube.commentThread",
          reason: "forbidden",
        }],
      },
    }), { status: 403 }),
  })
  await assert.rejects(
    api.insertTopLevelComment({
      accessToken: "token",
      videoId: "video",
      commentText: "hi",
    }),
    (error) => error instanceof YouTubeDataApiError
      && error.code === "youtube_forbidden"
      && error.status === 403
      && error.context.operation === "insert-top-level-comment"
      && error.context.providerReason === "forbidden"
      && error.message.includes("caller does not have permission")
      && !error.message.includes("Bearer")
      && error.outcome === "failed",
    "A definite 403 must retain safe provider details and must not be misreported as a short-comment validation failure.",
  )
})


test("classifies forbidden responses from provider evidence and preserves redacted diagnostics", async () => {
  const cases = [
    {
      message: "The video identified by the videoId parameter has disabled comments.",
      reason: "forbidden",
      expected: "comments_disabled",
    },
    {
      message: "The caller is not allowed to comment on this video.",
      reason: "forbidden",
      expected: "video_comment_restricted",
    },
    {
      message: "Insufficient authentication scopes for this request.",
      reason: "forbidden",
      expected: "reauthorization_required",
    },
    {
      message: "The caller does not have permission to comment on this video.",
      reason: "forbidden",
      expected: "youtube_forbidden",
    },
  ]
  for (const item of cases) {
    const api = createYoutubeDataApi({
      fetchImpl: async () => new Response(JSON.stringify({
        error: {
          code: 403,
          message: item.message,
          errors: [{
            domain: "youtube.commentThread",
            reason: item.reason,
          }],
        },
      }), { status: 403 }),
    })
    await assert.rejects(
      api.insertTopLevelComment({
        accessToken: "secret-access-token",
        videoId: "video",
        commentText: "comment",
      }),
      (error) => error instanceof YouTubeDataApiError
        && error.code === item.expected
        && error.status === 403
        && error.context.providerCode === 403
        && error.context.providerMessage === item.message
        && error.context.providerReason === "forbidden"
        && error.context.operation === "insert-top-level-comment"
        && error.outcome === "failed",
    )
  }
})

test("redacts credentials echoed by provider diagnostics", async () => {
  const api = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({
      error: {
        code: 403,
        message: "Rejected Authorization: Bearer ya29.example-secret-value",
        errors: [{ reason: "forbidden" }],
      },
    }), { status: 403 }),
  })
  await assert.rejects(
    api.insertTopLevelComment({
      accessToken: "secret-access-token",
      videoId: "video",
      commentText: "comment",
    }),
    (error) => error instanceof YouTubeDataApiError
      && !error.context.providerMessage.includes("ya29.example-secret-value")
      && !error.context.providerMessage.includes("secret-access-token")
      && !error.message.includes("ya29.example-secret-value"),
  )
})


test("preserves provider diagnostics and the update operation for rejected comment edits", async () => {
  const api = createYoutubeDataApi({
    fetchImpl: async () => new Response(JSON.stringify({
      error: {
        code: 403,
        message: "The caller is not allowed to comment on this video.",
        errors: [{ reason: "forbidden" }],
      },
    }), { status: 403 }),
  })
  await assert.rejects(
    api.updateTopLevelComment({
      accessToken: "secret-access-token",
      commentId: "existing-comment",
      commentText: "updated comment",
    }),
    (error) => error instanceof YouTubeDataApiError
      && error.code === "video_comment_restricted"
      && error.context.operation === "update-top-level-comment"
      && error.context.status === 403
      && error.context.providerCode === 403
      && error.context.providerReason === "forbidden"
      && error.context.providerMessage.includes("not allowed to comment"),
  )
})
