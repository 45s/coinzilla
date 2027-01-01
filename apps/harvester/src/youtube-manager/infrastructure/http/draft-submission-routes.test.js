import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

const origin = "http://127.0.0.1:4200"
const csrfToken = "draft-routes-csrf-token-01234567890123456789"
const csrfHash = createHash("sha256").update(csrfToken).digest("base64url")

async function withServer({ serverOptions = {}, run }) {
  const { server } = createYoutubeManagerServer({
    resolveSession: async () => ({ ownerId: "local-owner",
csrfHash }),
    ...serverOptions,
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    await run(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function mutationHeaders() {
  return {
    origin,
    "sec-fetch-site": "same-site",
    "content-type": "application/json",
    cookie: `youtube_manager_session=opaque-session-012345678901234567890123; youtube_manager_csrf=${csrfToken}`,
    "x-csrf-token": csrfToken,
  }
}

test("creates and lists owner-scoped drafts through the authenticated API", async () => {
  let created
  let listedOwner
  await withServer({
    serverOptions: {
      createDraft: async (input) => {
        created = input
        return { id: "draft-1",
...input,
status: "draft" }
      },
      listDrafts: async ({ ownerId }) => {
        listedOwner = ownerId
        return [{ id: "draft-1",
status: "draft" }]
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          accountId: "account-1",
          videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
          body: "my comment",
        }),
      })
      assert.equal(response.status, 201)
      assert.equal((await response.json()).draft.id, "draft-1")
      assert.deepEqual(created, {
        ownerId: "local-owner",
        accountId: "account-1",
        videoUrl: "https://www.youtube.com/watch?v=abcdefghijk",
        body: "my comment",
      })

      const list = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        headers: { origin },
      })
      assert.equal(list.status, 200)
      assert.deepEqual(await list.json(), { drafts: [{ id: "draft-1",
status: "draft" }] })
      assert.equal(listedOwner, "local-owner")
    },
  })
})

test("rejects draft mutations without CSRF and prepares drafts through one explicit action", async () => {
  let prepared
  await withServer({
    serverOptions: {
      markDraftReady: async (input) => {
        prepared = input
        return { id: input.draftId,
status: "ready" }
      },
    },
    run: async (port) => {
      const rejected = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-1/ready`, {
        method: "POST",
        headers: { origin,
"sec-fetch-site": "same-site" },
      })
      assert.equal(rejected.status, 403)

      const accepted = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-1/ready`, {
        method: "POST",
        headers: mutationHeaders(),
      })
      assert.equal(accepted.status, 200)
      assert.deepEqual(await accepted.json(), { draft: { id: "draft-1",
status: "ready" } })
      assert.deepEqual(prepared, { ownerId: "local-owner",
draftId: "draft-1" })
    },
  })
})

test("updates and cancels only the selected owner's individual draft", async () => {
  let updated
  let cancelled
  await withServer({
    serverOptions: {
      updateDraft: async (input) => {
        updated = input
        return { id: input.draftId,
status: "draft" }
      },
      cancelDraft: async (input) => {
        cancelled = input
        return { id: input.draftId,
status: "cancelled" }
      },
    },
    run: async (port) => {
      const update = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-2`, {
        method: "PATCH",
        headers: mutationHeaders(),
        body: JSON.stringify({
          accountId: "account-2",
          videoUrl: "https://youtu.be/abcdefghijk",
          body: "revised comment",
        }),
      })
      assert.equal(update.status, 200)
      assert.deepEqual(updated, {
        ownerId: "local-owner",
        draftId: "draft-2",
        accountId: "account-2",
        videoUrl: "https://youtu.be/abcdefghijk",
        body: "revised comment",
      })

      const cancel = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-2/cancel`, {
        method: "POST",
        headers: mutationHeaders(),
      })
      assert.equal(cancel.status, 200)
      assert.deepEqual(cancelled, { ownerId: "local-owner",
draftId: "draft-2" })
    },
  })
})

test("submits only one explicitly confirmed draft and exposes durable history", async () => {
  let submission
  let historyOwner
  await withServer({
    serverOptions: {
      submitComment: async (input) => {
        submission = input
        return { id: "submission-1",
status: "succeeded",
youtubeCommentId: "comment-1" }
      },
      listSubmissionHistory: async ({ ownerId, draftId }) => {
        historyOwner = { ownerId,
draftId }
        return [{ id: "submission-1",
status: "succeeded" }]
      },
    },
    run: async (port) => {
      const rejected = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-3/submit`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({ confirmed: false,
submissionKey: "submission-key-0001" }),
      })
      assert.equal(rejected.status, 400)

      const accepted = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-3/submit`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({ confirmed: true,
submissionKey: "submission-key-0001" }),
      })
      assert.equal(accepted.status, 200)
      assert.deepEqual(await accepted.json(), {
        submission: { id: "submission-1",
status: "succeeded",
youtubeCommentId: "comment-1" },
      })
      assert.deepEqual(submission, {
        ownerId: "local-owner",
        draftId: "draft-3",
        submissionKey: "submission-key-0001",
        confirmed: true,
      })

      const history = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/submissions?draftId=draft-3`, {
        headers: { origin },
      })
      assert.equal(history.status, 200)
      assert.deepEqual(await history.json(), { submissions: [{ id: "submission-1",
status: "succeeded" }] })
      assert.deepEqual(historyOwner, { ownerId: "local-owner",
draftId: "draft-3" })
    },
  })
})

test("maps domain conflicts without returning internal error details", async () => {
  await withServer({
    serverOptions: {
      createDraft: async () => {
        throw Object.assign(new Error("private database detail"), { code: "ACCOUNT_NOT_CONNECTED" })
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          accountId: "account-1",
          videoUrl: "https://youtu.be/abcdefghijk",
          body: "comment",
        }),
      })
      assert.equal(response.status, 409)
      const body = await response.json()
      assert.equal(body.error.code, "ACCOUNT_NOT_CONNECTED")
      assert.equal(JSON.stringify(body).includes("private database detail"), false)
    },
  })
})

test("permits a same-site PATCH preflight only with the approved CSRF and content headers", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-1`, {
        method: "OPTIONS",
        headers: {
          origin,
          "sec-fetch-site": "same-site",
          "access-control-request-method": "PATCH",
          "access-control-request-headers": "content-type, x-csrf-token",
        },
      })
      assert.equal(response.status, 204)
      assert.match(response.headers.get("access-control-allow-methods") ?? "", /PATCH/)
      assert.equal(response.headers.get("access-control-allow-origin"), origin)
    },
  })
})


test("updates one owner-scoped published comment through a CSRF-protected route", async () => {
  let updateInput
  await withServer({
    serverOptions: {
      updatePublishedComment: async (input) => {
        updateInput = input
        return {
          id: "draft-1",
          body: input.body,
        }
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/comments/submission-1`, {
        method: "PATCH",
        headers: mutationHeaders(),
        body: JSON.stringify({ body: "edited published comment" }),
      })
      assert.equal(response.status, 200, "The paired owner may edit a known published comment.")
      assert.deepEqual(await response.json(), {
        comment: {
          id: "draft-1",
          body: "edited published comment",
        },
      })
      assert.deepEqual(updateInput, {
        ownerId: "local-owner",
        submissionId: "submission-1",
        body: "edited published comment",
      }, "The route must bind the edit to the authenticated owner and selected submission.")
    },
  })
})


test("rejects a published comment edit without CSRF authorization", async () => {
  let updateCalled = false
  await withServer({
    serverOptions: {
      updatePublishedComment: async () => {
        updateCalled = true
        return {
          id: "draft-1",
          body: "edited comment",
        }
      },
    },
    run: async (port) => {
      const headers = mutationHeaders()
      delete headers["x-csrf-token"]
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/comments/submission-1`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ body: "edited comment" }),
      })
      assert.equal(response.status, 403, "A comment edit without the paired CSRF token must be rejected.")
      assert.equal(updateCalled, false, "Rejected requests must not reach the comment update use case.")
    },
  })
})
