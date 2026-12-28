import assert from "node:assert/strict"
import test from "node:test"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createYoutubeAccountRepository } from "./create-youtube-account-repository.js"
import { createCommentDraftRepository } from "./create-comment-draft-repository.js"
import { createCommentSubmissionRepository, CommentSubmissionError } from "./create-comment-submission-repository.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"

function expectThrows({ action, expected, code }) {
  let error
  try {
    action()
  } catch (caught) {
    error = caught
  }
  assert.ok(error instanceof Error, "The action must throw an Error.")
  if (expected instanceof RegExp) {
    assert.match(error.message, expected)
  } else if (typeof expected === "function") {
    const isErrorClass = expected === Error || expected.prototype instanceof Error
    assert.equal(isErrorClass ? error instanceof expected : expected(error), true)
  }
  if (code) {
    assert.equal(error.code, code)
  }
  return error
}

function isDraftNotReadyOrAccountNotConnected(error) {
  return ["DRAFT_NOT_READY", "ACCOUNT_NOT_CONNECTED"].includes(error.code)
}

async function expectRejects({ action, expected, code }) {
  const matcher = expected ?? ((error) => error.code === code)
  return assert.rejects(action, matcher)
}

async function withReadyDraft(run) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const cipher = createCredentialCipher({ keys: { v1: Buffer.alloc(32, 8) },
activeKeyVersion: "v1" })
  const accounts = createYoutubeAccountRepository({ database,
cipher })
  const drafts = createCommentDraftRepository({ database })
  const submissions = createCommentSubmissionRepository({ database })
  try {
    const accountId = await accounts.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: { subject: "google-subject",
email: null,
displayName: null },
      scopes: ["youtube.force-ssl"],
      refreshToken: "refresh-token",
    })
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      body: "one confirmed comment",
    })
    drafts.markReady({ ownerId: "owner-a",
draftId: draft.id })
    await run({ database,
accounts,
drafts,
submissions,
accountId,
draftId: draft.id })
  } finally {
    await database.close()
  }
}

test("creates one pending submission and returns the existing result for duplicate idempotency keys", async () => {
  await withReadyDraft(async ({ submissions, draftId }) => {
    const first = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000001",
    })
    assert.equal(first.created, true)
    assert.equal(first.submission.status, "pending")
    assert.equal(first.videoId, "abcdefghijk")
    assert.equal(first.commentText, "one confirmed comment")

    const replay = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000001",
    })
    assert.equal(replay.created, false)
    assert.equal(replay.submission.id, first.submission.id)
    assert.equal(replay.submission.status, "pending")
    assert.equal(submissions.list({ ownerId: "owner-a" }).length, 1)
  })
})

test("finalizes exactly once and blocks retry after success or uncertain outcome", async () => {
  await withReadyDraft(async ({ submissions, draftId }) => {
    const pending = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000002",
    })
    const succeeded = submissions.complete({
      ownerId: "owner-a",
      submissionId: pending.submission.id,
      status: "succeeded",
      youtubeCommentId: "youtube-comment-id",
    })
    assert.equal(succeeded.status, "succeeded")
    assert.equal(succeeded.youtubeCommentId, "youtube-comment-id")
    expectThrows({
      action: submissions.complete.bind(submissions, {
        ownerId: "owner-a",
        submissionId: pending.submission.id,
        status: "failed",
        errorCode: "duplicate",
      }),
      code: "SUBMISSION_NOT_PENDING",
    })
    await expectRejects({
      action: submissions.begin.bind(submissions, {
        ownerId: "owner-a",
        draftId,
        submissionKey: "confirm-key-00000003",
      }),
      code: "SUBMISSION_NOT_RETRYABLE",
    })
  })
})

test("persists a safe human-readable reason with failed and unknown submission outcomes", async () => {
  await withReadyDraft(async ({ submissions, draftId }) => {
    const pending = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000009",
    })
    const failed = submissions.complete({
      ownerId: "owner-a",
      submissionId: pending.submission.id,
      status: "failed",
      errorCode: "comments_disabled",
      errorMessage: "Comments are disabled for this video.",
    })
    assert.equal(failed.errorCode, "comments_disabled")
    assert.equal(failed.errorMessage, "Comments are disabled for this video.")
    assert.equal(submissions.list({ ownerId: "owner-a" })[0].errorMessage,
      "Comments are disabled for this video.")
  })
})

test("allows a new explicit attempt only after a definite failure", async () => {
  await withReadyDraft(async ({ submissions, draftId }) => {
    const first = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000004",
    })
    submissions.complete({
      ownerId: "owner-a",
      submissionId: first.submission.id,
      status: "failed",
      errorCode: "comments_disabled",
      errorMessage: "Comments are disabled for this video.",
    })
    const second = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000005",
    })
    assert.equal(second.created, true)
    assert.equal(second.submission.attemptNumber, 2)
  })
})

test("marks interrupted pending work unknown and never retries it automatically", async () => {
  await withReadyDraft(async ({ submissions, draftId }) => {
    const pending = await submissions.begin({
      ownerId: "owner-a",
      draftId,
      submissionKey: "confirm-key-00000006",
    })
    assert.equal(submissions.markInterruptedPendingUnknown(), 1)
    const interrupted = submissions.get({ ownerId: "owner-a",
submissionId: pending.submission.id })
    assert.equal(interrupted.status, "unknown")
    assert.equal(interrupted.errorCode, "process_interrupted")
    assert.equal(interrupted.errorMessage,
      "Harvester stopped before the outcome was recorded. YouTube may have accepted the comment; do not retry automatically.")
    await expectRejects({
      action: submissions.begin.bind(submissions, {
        ownerId: "owner-a",
        draftId,
        submissionKey: "confirm-key-00000007",
      }),
      code: "SUBMISSION_NOT_RETRYABLE",
    })
  })
})

test("enforces owner, ready-draft and connected-account boundaries", async () => {
  await withReadyDraft(async ({ submissions, drafts, accounts, draftId, accountId }) => {
    await expectRejects({
      action: submissions.begin.bind(submissions, {
        ownerId: "owner-b",
        draftId,
        submissionKey: "confirm-key-00000008",
      }),
      expected: CommentSubmissionError,
    })
    assert.equal(accounts.disconnect({ ownerId: "owner-a",
accountId }), true)
    await expectRejects({
      action: submissions.begin.bind(submissions, {
        ownerId: "owner-a",
        draftId,
        submissionKey: "confirm-key-00000009",
      }),
      expected: isDraftNotReadyOrAccountNotConnected,
    })
    assert.deepEqual(submissions.list({ ownerId: "owner-b" }), [])
    assert.equal(drafts.get({ ownerId: "owner-b",
draftId }), null)
  })
})
