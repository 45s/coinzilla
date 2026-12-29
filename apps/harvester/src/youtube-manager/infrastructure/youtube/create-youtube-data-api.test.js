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
