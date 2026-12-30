import assert from "node:assert/strict"
import test from "node:test"
import { createCommentSubmissionUseCases } from "./create-comment-submission-use-cases.js"

function createCallLedger() {
  return {
    begin: [],
    token: [],
    submit: [],
    complete: [],
    list: [],
    reauthorization: [],
    update: [],
  }
}

function createSubmissionFake({
  calls,
  overrides,
}) {
  return {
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
        errorMessage: input.errorMessage ?? null,
      }
    },
    list(input) {
      calls.list.push(input)
      return []
    },
    get(input) {
      return {
        id: input.submissionId,
        draftId: "draft-id",
        accountId: "assigned-account",
        status: "succeeded",
        youtubeCommentId: "comment-id",
      }
    },
  }
}

function createGoogleAccountsFake({
  calls,
  overrides,
}) {
  return {
    async getAccessToken(input) {
      calls.token.push(input)
      if (overrides.tokenError) {
        throw overrides.tokenError
      }
      return {
        accessToken: "ephemeral-access-token",
        expiresIn: 3600,
      }
    },
    async markAccountReauthorizationRequired(input) {
      calls.reauthorization.push(input)
    },
  }
}

function createYoutubeApiFake({
  calls,
  overrides,
}) {
  return {
    async updateTopLevelComment(input) {
      calls.update.push(input)
      if (overrides.updateApiError) {
        throw overrides.updateApiError
      }
      return {
    commentId: input.commentId,
  }
    },
    async insertTopLevelComment(input) {
      calls.submit.push(input)
      if (overrides.apiError) {
        throw overrides.apiError
      }
      return {
        threadId: "thread-id",
        commentId: "comment-id",
      }
    },
  }
}

function createFakes(overrides = {}) {
  const calls = createCallLedger()
  const dependencies = {
    submissions: createSubmissionFake({
      calls,
      overrides,
    }),
    googleAccounts: createGoogleAccountsFake({
      calls,
      overrides,
    }),
    youtubeApi: createYoutubeApiFake({
      calls,
      overrides,
    }),
    drafts: {
      get: (input) => ({
        id: "draft-id",
        accountId: overrides.draftAccountId ?? "assigned-account",
        videoId: "abcdefghijk",
        body: "old comment",
        status: "ready",
        ...input,
      }),
      updatePublishedComment: (input) => {
        calls.update.push(input)
        return {
          id: "draft-id",
          body: input.body,
        }
      },
    },
  }
  return {
    calls,
    useCases: createCommentSubmissionUseCases(dependencies),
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

test("persists a key-ring-specific explanation when the assigned credential cannot be decrypted", async () => {
  const { useCases } = createFakes({
    tokenError: Object.assign(new Error("credential key unavailable"), {
      code: "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE",
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-key-missing",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.equal(result.errorCode, "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE")
  assert.equal(result.errorMessage,
    "The encryption key version required by this Google account is missing. Restore it in YOUTUBE_MANAGER_CREDENTIAL_KEYS before submitting.")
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
    errorMessage: null,
  })
  assert.deepEqual(calls.token, [
    {
      ownerId: "owner",
      accountId: "assigned-account",
    },
  ])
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

test("rejects a published comment whose stored draft is assigned to another account", async () => {
  const { calls, useCases } = createFakes({ draftAccountId: "different-account" })
  await assert.rejects(useCases.updatePublishedComment({
    ownerId: "owner",
    submissionId: "submission-id",
    body: "edited comment",
  }), (error) => error.code === "PUBLISHED_COMMENT_NOT_EDITABLE",
  "The edit must reject an account mismatch before obtaining credentials or calling YouTube.")
  assert.deepEqual(calls.token, [], "A mismatched account must never receive an access token for this edit.")
  assert.deepEqual(calls.update, [], "A mismatched account must never call comments.update or persist an edit.")
})

test("marks the account for reauthorization when YouTube rejects a published comment edit", async () => {
  const { calls, useCases } = createFakes({
    updateApiError: Object.assign(new Error("reauthorization required"), {
      code: "reauthorization_required",
    }),
  })
  await assert.rejects(useCases.updatePublishedComment({
    ownerId: "owner",
    submissionId: "submission-id",
    body: "edited comment",
  }), /reauthorization required/, "A denied edit must surface the account reauthorization failure.")
  assert.deepEqual(calls.reauthorization, [{
    ownerId: "owner",
    accountId: "assigned-account",
  }])
  assert.equal(calls.update.length, 1)
})

test("does not call YouTube when the assigned Google account needs reauthorization", async () => {
  const { calls, useCases } = createFakes({
    tokenError: Object.assign(new Error("reauthorization required"), {
      code: "reauthorization_required",
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0003",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.equal(result.errorCode, "reauthorization_required")
  assert.equal(result.errorMessage, "The assigned Google account must be reauthorized before another submission.")
  assert.deepEqual(calls.submit, [])
  assert.equal(calls.complete[0].status, "failed")
})

test("records ambiguous YouTube outcomes without retrying or rotating accounts", async () => {
  const { calls, useCases } = createFakes({
    apiError: Object.assign(new Error("network outcome unknown"), {
      code: "youtube_network_outcome_unknown",
      outcome: "unknown",
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0004",
    confirmed: true,
  })
  assert.equal(result.status, "unknown")
  assert.equal(result.errorCode, "youtube_network_outcome_unknown")
  assert.equal(result.errorMessage, "The YouTube request outcome is unknown. YouTube may have accepted the comment; do not retry this draft automatically.")
  assert.equal(calls.submit.length, 1)
  assert.equal(calls.complete[0].status, "unknown")
  assert.deepEqual(calls.reauthorization, [])
})

test("marks the assigned account for reauthorization after an authorization failure", async () => {
  const { calls, useCases } = createFakes({
    apiError: Object.assign(new Error("authorization expired"), {
      code: "reauthorization_required",
      outcome: "failed",
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0005",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.deepEqual(calls.reauthorization, [{
    ownerId: "owner",
    accountId: "assigned-account",
  }])
})

test("returns an existing idempotent submission without calling Google or YouTube again", async () => {
  const existing = {
    created: false,
    submission: {
      id: "existing",
      status: "unknown",
    },
  }
  const { calls, useCases } = createFakes({ started: existing })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "confirmation-key-0006",
    confirmed: true,
  })
  assert.equal(result.id, "existing")
  assert.deepEqual(calls.token, [])
  assert.deepEqual(calls.submit, [])
})


test("edits only an existing successful comment using its persisted YouTube ID", async () => {
  const { calls, useCases } = createFakes()
  const result = await useCases.updatePublishedComment({
    ownerId: "owner",
    submissionId: "submission-id",
    body: "edited comment body",
  })
  assert.deepEqual(result, {
    id: "draft-id",
    body: "edited comment body",
  })
  assert.deepEqual(calls.token, [
    {
      ownerId: "owner",
      accountId: "assigned-account",
    },
  ])
  assert.deepEqual(calls.update, [
    {
      accessToken: "ephemeral-access-token",
      commentId: "comment-id",
      commentText: "edited comment body",
    },
    {
      ownerId: "owner",
      draftId: "draft-id",
      submissionId: "submission-id",
      body: "edited comment body",
    },
  ])
  assert.deepEqual(calls.submit, [], "Editing an existing comment must never insert a duplicate comment.")
})


test("persists safe provider diagnostics without misdirecting generic forbidden responses to reconnect", async () => {
  const { calls, useCases } = createFakes({
    apiError: Object.assign(new Error("provider rejection"), {
      code: "youtube_forbidden",
      outcome: "failed",
      status: 403,
      context: {
        component: "youtube-manager",
        operation: "insert-top-level-comment",
        status: 403,
        providerCode: 403,
        providerMessage: "The caller does not have permission to comment on this video.",
        providerReason: "forbidden",
      },
    }),
  })
  const result = await useCases.confirmAndSubmit({
    ownerId: "owner",
    draftId: "draft-id",
    submissionKey: "provider-diagnostics-0001",
    confirmed: true,
  })
  assert.equal(result.status, "failed")
  assert.equal(result.errorCode, "youtube_forbidden")
  assert.match(result.errorMessage, /HTTP status: 403/)
  assert.match(result.errorMessage, /Operation: insert-top-level-comment/)
  assert.match(result.errorMessage, /Provider code: 403/)
  assert.match(result.errorMessage, /The caller does not have permission to comment on this video/)
  assert.match(result.errorMessage, /forbidden/)
  assert.doesNotMatch(result.errorMessage, /reconnect/i)
  assert.deepEqual(calls.reauthorization, [], "A generic 403 must not invalidate an otherwise valid Google account.")
})
