import assert from "node:assert/strict"
import test from "node:test"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createYoutubeAccountRepository } from "./create-youtube-account-repository.js"
import { createCommentDraftRepository, CommentDraftError } from "./create-comment-draft-repository.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"

async function withDrafts(run) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const cipher = createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 5) },
    activeKeyVersion: "v1",
  })
  const accounts = createYoutubeAccountRepository({ database,
cipher })
  const drafts = createCommentDraftRepository({ database })
  try {
    const accountId = await accounts.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: { subject: "google-subject",
email: "person@example.com",
displayName: "Person" },
      scopes: ["youtube.force-ssl"],
      refreshToken: "encrypted-refresh-token",
    })
    await run({ database,
accounts,
drafts,
accountId })
  } finally {
    await database.close()
  }
}

const VIDEO_URL = "https://www.youtube.com/watch?v=abcdefghijk"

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

test("creates owner-scoped drafts assigned to a connected account and stores only the parsed video ID", async () => {
  await withDrafts(async ({ drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "  A manually written comment.  ",
    })
    assert.equal(draft.accountId, accountId)
    assert.equal(draft.videoId, "abcdefghijk")
    assert.equal(draft.body, "A manually written comment.")
    assert.equal(draft.status, "draft")
    assert.equal(drafts.list({ ownerId: "owner-a" }).length, 1)
    assert.deepEqual(drafts.list({ ownerId: "owner-b" }), [])
    assert.equal(drafts.get({ ownerId: "owner-b",
draftId: draft.id }), null)
  })
})

test("requires an explicitly connected account and valid video URL/comment body", async () => {
  await withDrafts(async ({ drafts, accountId, accounts }) => {
    expectThrows({
      action: drafts.create.bind(drafts, {
        ownerId: "owner-a",
        accountId: "missing-account",
        videoUrl: VIDEO_URL,
        body: "comment",
      }),
      expected: CommentDraftError,
      code: "ACCOUNT_NOT_CONNECTED",
    })
    for (const videoUrl of ["abcdefghijk", "https://attacker.example/watch?v=abcdefghijk"]) {
      expectThrows({
        action: drafts.create.bind(drafts, { ownerId: "owner-a",
accountId,
videoUrl,
body: "comment" }),
        expected: /YouTube video URL|supported HTTPS YouTube host/,
      })
    }
    for (const body of [" ", "x".repeat(10_001)]) {
      expectThrows({
        action: drafts.create.bind(drafts, { ownerId: "owner-a",
accountId,
videoUrl: VIDEO_URL,
body }),
        expected: /comment must contain/,
      })
    }
    assert.equal(accounts.disconnect({ ownerId: "owner-a",
accountId }), true)
    expectThrows({
      action: drafts.create.bind(drafts, { ownerId: "owner-a",
accountId,
videoUrl: VIDEO_URL,
body: "comment" }),
      code: "ACCOUNT_NOT_CONNECTED",
    })
  })
})

test("prepares a draft explicitly and returns edits to draft state", async () => {
  await withDrafts(async ({ drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "first draft",
    })
    assert.equal(drafts.markReady({ ownerId: "owner-a",
draftId: draft.id }).status, "ready")
    const edited = drafts.update({
      ownerId: "owner-a",
      draftId: draft.id,
      accountId,
      videoUrl: "https://youtu.be/abcdefghijk",
      body: "edited draft",
    })
    assert.equal(edited.status, "draft")
    assert.equal(edited.body, "edited draft")
    assert.equal(edited.videoId, "abcdefghijk")
  })
})

test("prevents cancellation after any submission history exists", async () => {
  await withDrafts(async ({ database, drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "confirmed text",
    })
    database.prepare(
      "INSERT INTO comment_submissions (id, owner_id, draft_id, account_id, submission_key, attempt_number, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("submission-1", "owner-a", draft.id, accountId, "idempotency-key-1", 1, "pending", new Date().toISOString())
    expectThrows({
      action: drafts.cancel.bind(drafts, { ownerId: "owner-a",
draftId: draft.id }),
      code: "DRAFT_HAS_SUBMISSION",
    })
  })
})

test("cancels drafts only for their owner and refuses edits after cancellation", async () => {
  await withDrafts(async ({ drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "comment",
    })
    expectThrows({
      action: drafts.cancel.bind(drafts, { ownerId: "owner-b",
draftId: draft.id }),
      expected: /cannot be cancelled/,
    })
    assert.equal(drafts.cancel({ ownerId: "owner-a",
draftId: draft.id }).status, "cancelled")
    expectThrows({
      action: drafts.update.bind(drafts, {
        ownerId: "owner-a",
        draftId: draft.id,
        accountId,
        videoUrl: VIDEO_URL,
        body: "changed",
      }),
      expected: /no longer be edited/,
    })
  })
})


test("updates the stored body only for an owner-scoped successful YouTube comment", async () => {
  await withDrafts(async ({ database, drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "original published comment",
    })
    const timestamp = new Date().toISOString()
    database.prepare(
      `INSERT INTO comment_submissions (
        id, owner_id, draft_id, account_id, submission_key, attempt_number,
        status, youtube_comment_id, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?)`,
    ).run(
      "submission-published", "owner-a", draft.id, accountId,
      "published-comment-key-01", 1, "youtube-comment-1", timestamp, timestamp,
    )

    const updated = drafts.updatePublishedComment({
      ownerId: "owner-a",
      draftId: draft.id,
      submissionId: "submission-published",
      body: "edited published comment",
    })

    assert.equal(
      updated.body,
      "edited published comment",
      "The local current body must match the successfully edited YouTube comment.",
    )
    assert.equal(
      drafts.get({
        ownerId: "owner-b",
        draftId: draft.id,
      }),
      null,
      "Another owner must not read the comment record.",
    )
    expectThrows({
      action: drafts.updatePublishedComment.bind(drafts, {
        ownerId: "owner-b",
        draftId: draft.id,
        submissionId: "submission-published",
        body: "unauthorized edit",
      }),
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
    })
  })
})

test("refuses to update comments without a successful known YouTube comment ID", async () => {
  await withDrafts(async ({ database, drafts, accountId }) => {
    const draft = drafts.create({
      ownerId: "owner-a",
      accountId,
      videoUrl: VIDEO_URL,
      body: "original comment",
    })
    const timestamp = new Date().toISOString()
    database.prepare(
      `INSERT INTO comment_submissions (
        id, owner_id, draft_id, account_id, submission_key, attempt_number,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?)`,
    ).run("submission-unknown", "owner-a", draft.id, accountId, "unknown-comment-key-01", 1, timestamp)

    expectThrows({
      action: drafts.updatePublishedComment.bind(drafts, {
        ownerId: "owner-a",
        draftId: draft.id,
        submissionId: "submission-unknown",
        body: "must not edit",
      }),
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
    })
  })
})
