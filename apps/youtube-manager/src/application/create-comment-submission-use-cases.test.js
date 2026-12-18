import assert from "node:assert/strict"
import test from "node:test"
import { createCommentSubmissionUseCases } from "./create-comment-submission-use-cases.js"

function createFakes(overrides = {}) {
  const calls = { begin: [],
token: [],
submit: [],
complete: [],
list: [],
reauthorization: [] }
  const submissions = {
    async begin(input) {
      calls.begin.push(input)
      return overrides.started ?? {
        created: true,
        submission: {
          id: "submission-id",
          draftId: "draft-id",
          accountId: "assigned-account",
          status: "pending",
          attemptNumber: 1,
        },
        videoId: "abcdefghijk",
        commentText: "one confirmed comment",
      }
    },
    complete(input) {
      calls.complete.push(input)
      return {
        id: input.submissionId,
        status: input.status,
        youtubeCommentId: input.youtubeCommentId ?? null,
        errorCode: input.errorCode ?? null,
      }
    },
    list(input) {
      calls.list.push(input)
      return []
    },
  }
  const googleAccounts = {
    async getAccessToken(input) {
      calls.token.push(input)
      if (overrides.tokenError) {throw overrides.tokenError}
      return { accessToken: "ephemeral-access-token",
expiresIn: 3600 }
    },
    async markAccountReauthorizationRequired(input) {
      calls.reauthorization.push(input)
    },
  }
  const youtubeApi = {
    async insertTopLevelComment(input) {
      calls.submit.push(input)
      if (overrides.apiError) {throw overrides.apiError}
      return { threadId: "thread-id",
commentId: "comment-id" }
    },
  }
  return {
    calls,
    useCases: createCommentSubmissionUseCases({ submissions,
googleAccounts,
youtubeApi }),
  }
}

test("requires explicit human confirmation before creating a submission", async () => {
  const { calls, useCases } = createFakes()
  await assert.rejects(
    useCases.confirmAndSubmit({
      ownerId: "owner",
      draftId: "draft-id",
      submissionKey: "confirmation-key-0001",
      confirmed: false,
    }),
    (error) => error.code === "CONFIRMATION_REQUIRED",
  )
  assert.deepEqual(calls.begin, [])
  assert.deepEqual(calls.submit, [])
})

test("submits only the assigned draft account and records the confirmed result", async () => {
  const { calls, useCases } = createFakes()
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0002",
    confirmed: true,
  })
  assert.deepEqual(result, {
    id: "submission-id",
    status: "succeeded",
    youtubeCommentId: "comment-id",
    errorCode: null,
  })
  assert.deepEqual(calls.token, [{ ownerId: "owner",
accountId: "assigned-account" }])
  assert.deepEqual(calls.submit, [{
    accessToken: "ephemeral-access-token",
    videoId: "abcdefghijk",
    commentText: "one confirmed comment",
  }])
  assert.deepEqual(calls.complete[0], {
    ownerId: "owner",
    submissionId: "submission-id",
    status: "succeeded",
    youtubeCommentId: "comment-id",
  })
})

test("does not repeat a submission when the same idempotency key already exists", async () => {
  const { calls, useCases } = createFakes({
    started: {
      created: false,
      submission: { id: "existing",
status: "unknown" },
    },
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0003",
    confirmed: true,
  })
  assert.deepEqual(result, { id: "existing",
status: "unknown" })
  assert.deepEqual(calls.token, [])
  assert.deepEqual(calls.submit, [])
  assert.deepEqual(calls.complete, [])
})

test("persists definite API failures separately from ambiguous outcomes", async () => {
  const failed = createFakes({
    apiError: Object.assign(new Error("private YouTube response"), {
      code: "comments_disabled",
      outcome: "failed",
    }),
  })
  const failedResult = await failed.useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0004",
    confirmed: true,
  })
  assert.equal(failedResult.status, "failed")
  assert.equal(failedResult.errorCode, "comments_disabled")

  const unknown = createFakes({
    apiError: Object.assign(new Error("socket reset"), {
      code: "youtube_network_outcome_unknown",
      outcome: "unknown",
    }),
  })
  const unknownResult = await unknown.useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0005",
    confirmed: true,
  })
  assert.equal(unknownResult.status, "unknown")
  assert.equal(unknownResult.youtubeCommentId, null)
})

test("records authorization failures without sending a YouTube mutation", async () => {
  const { calls, useCases } = createFakes({
    tokenError: Object.assign(new Error("secret"), { code: "REAUTHORIZATION_REQUIRED" }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0006",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.equal(result.errorCode, "REAUTHORIZATION_REQUIRED")
  assert.deepEqual(calls.submit, [])
})

test("lists owner-scoped submission history", () => {
  const { calls, useCases } = createFakes()
  useCases.listHistory({ ownerId: "owner",
draftId: "draft-id" })
  assert.deepEqual(calls.list, [{ ownerId: "owner",
draftId: "draft-id" }])
})

test("clears account credentials after YouTube rejects the access token", async () => {
  const { calls, useCases } = createFakes({
    apiError: Object.assign(new Error("private API error"), {
      code: "reauthorization_required",
      outcome: "failed",
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0007",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.deepEqual(calls.reauthorization, [{
    ownerId: "owner",
    accountId: "assigned-account",
  }])
})
