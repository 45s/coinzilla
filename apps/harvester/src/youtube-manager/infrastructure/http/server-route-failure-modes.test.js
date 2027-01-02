import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

const origin = "http://127.0.0.1:4200"
const csrfToken = "failure-modes-csrf-token-01234567890123456789"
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
    cookie: `youtube_manager_session=opaque-session-012345678901234567890123; youtube_manager_csrf=${csrfToken}`,
    "x-csrf-token": csrfToken,
    "content-type": "application/json",
  }
}

test("fails closed when optional account, OAuth, draft and submission handlers are not configured", async () => {
  await withServer({
    run: async (port) => {
      const getRoutes = [
        "/api/v1/youtube-manager/accounts",
        "/api/v1/youtube-manager/drafts",
        "/api/v1/youtube-manager/submissions",
      ]
      for (const route of getRoutes) {
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
          headers: { origin },
        })
        assert.equal(response.status, 503, `${route} must fail closed without its application handler.`)
      }

      const postRoutes = [
        ["/api/v1/youtube-manager/oauth/authorize", "{}"],
        ["/api/v1/youtube-manager/drafts", JSON.stringify({ accountId: "a",
videoUrl: "https://youtu.be/abcdefghijk",
body: "comment" })],
        ["/api/v1/youtube-manager/drafts/draft-1/ready", "{}"],
        ["/api/v1/youtube-manager/drafts/draft-1/cancel", "{}"],
        ["/api/v1/youtube-manager/drafts/draft-1/submit", JSON.stringify({ confirmed: true,
submissionKey: "confirmation-key-0001" })],
      ]
      for (const [route, body] of postRoutes) {
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: "POST",
          headers: mutationHeaders(),
          body,
        })
        assert.equal(response.status, 503, `${route} must fail closed without its application handler.`)
      }

      const update = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-1`, {
        method: "PATCH",
        headers: mutationHeaders(),
        body: JSON.stringify({ accountId: "a",
videoUrl: "https://youtu.be/abcdefghijk",
body: "comment" }),
      })
      assert.equal(update.status, 503)

      const disconnect = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/accounts/account-1`, {
        method: "DELETE",
        headers: mutationHeaders(),
      })
      assert.equal(disconnect.status, 503)

      const callback = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback`, { redirect: "manual" })
      assert.equal(callback.status, 303)
      assert.equal(callback.headers.get("location"), `${origin}/youtube-manager?youtubeManager=unavailable`)
    },
  })
})

test("fails closed when local session creation or storage is unavailable and on logout storage errors", async () => {
  await withServer({
    serverOptions: {
      resolveSession: async () => null,
    },
    run: async (port) => {
      const unauthenticated = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin,
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(unauthenticated.status, 503)

      const foreign = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: { origin: "https://attacker.example" },
      })
      assert.equal(foreign.status, 403)
    },
  })

  await withServer({
    serverOptions: {
      resolveSession: async () => {
        throw new Error("private storage detail")
      },
    },
    run: async (port) => {
      const unavailable = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin,
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(unavailable.status, 503)
      assert.equal((await unavailable.text()).includes("private storage detail"), false)
    },
  })

  await withServer({
    serverOptions: {
      revokeSession: async () => {
        throw new Error("private revoke failure")
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        method: "DELETE",
        headers: mutationHeaders(),
      })
      assert.equal(response.status, 503)
      assert.equal((await response.text()).includes("private revoke failure"), false)
    },
  })
})

test("rejects invalid session cookie contexts, invalid session output and invalid preflight methods", async () => {
  await withServer({
    serverOptions: {
      resolveSession: async () => null,
      createSession: async () => ({
        sessionId: "too-short",
        csrfToken: "also-too-short",
        maxAgeSeconds: 1800,
      }),
    },
    run: async (port) => {
      const invalidSession = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin,
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(invalidSession.status, 503)
      assert.equal(invalidSession.headers.get("set-cookie"), null)

      const invalidPreflight = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "OPTIONS",
        headers: {
          origin,
          "sec-fetch-site": "same-site",
          "access-control-request-method": "TRACE",
          "access-control-request-headers": "x-csrf-token",
        },
      })
      assert.equal(invalidPreflight.status, 403)
      assert.equal(invalidPreflight.headers.get("access-control-allow-origin"), origin)

      const invalidHeaderPreflight = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "OPTIONS",
        headers: {
          origin,
          "sec-fetch-site": "same-site",
          "access-control-request-method": "POST",
          "access-control-request-headers": "x-private-header",
        },
      })
      assert.equal(invalidHeaderPreflight.status, 403)
    },
  })
})

test("rejects malformed draft JSON and unknown route methods before calling use cases", async () => {
  let invoked = false
  await withServer({
    serverOptions: {
      createDraft: async () => {
        invoked = true
        return {}
      },
    },
    run: async (port) => {
      const malformed = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: mutationHeaders(),
        body: "{",
      })
      assert.equal(malformed.status, 400)
      assert.equal(malformed.headers.get("access-control-allow-origin"), origin)
      assert.equal(invoked, false)

      const wrongMethod = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts/draft-1/ready`, {
        method: "DELETE",
        headers: mutationHeaders(),
      })
      assert.equal(wrongMethod.status, 405)
      assert.equal(wrongMethod.headers.get("access-control-allow-origin"), origin)
      const missingRoute = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/not-a-route`, {
        headers: { origin },
      })
      assert.equal(missingRoute.status, 404)
      assert.equal(missingRoute.headers.get("access-control-allow-origin"), origin)
      assert.equal(invoked, false)
    },
  })
})


async function failOperation() {
  throw new Error("private operation detail")
}

function createFailingRouteOptions() {
  return {
    beginOAuthAuthorization: failOperation,
    completeOAuthAuthorization: failOperation,
    listAccounts: failOperation,
    disconnectAccount: failOperation,
    createDraft: failOperation,
    listDrafts: failOperation,
    updateDraft: failOperation,
    markDraftReady: failOperation,
    cancelDraft: failOperation,
    submitComment: failOperation,
    listSubmissionHistory: failOperation,
  }
}

function createAccountAndListFailureRequests() {
  return [
    {
      path: "/api/v1/youtube-manager/accounts",
      method: "GET",
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/accounts/account-1",
      method: "DELETE",
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/drafts",
      method: "GET",
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/submissions",
      method: "GET",
      expected: 503,
    },
  ]
}

function createDraftFailureRequests({ draftBody }) {
  return [
    {
      path: "/api/v1/youtube-manager/drafts",
      method: "POST",
      body: draftBody,
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/drafts/draft-1",
      method: "PATCH",
      body: draftBody,
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/drafts/draft-1/ready",
      method: "POST",
      body: "{}",
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/drafts/draft-1/cancel",
      method: "POST",
      body: "{}",
      expected: 503,
    },
    {
      path: "/api/v1/youtube-manager/drafts/draft-1/submit",
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        submissionKey: "confirmation-key-0001",
      }),
      expected: 503,
    },
  ]
}

function createFailingRequests() {
  const draftBody = JSON.stringify({
    accountId: "account-1",
    videoUrl: "https://youtu.be/abcdefghijk",
    body: "one confirmed comment",
  })
  return [
    {
      path: "/api/v1/youtube-manager/oauth/authorize",
      method: "POST",
      body: "{}",
      expected: 503,
    },
    ...createAccountAndListFailureRequests(),
    ...createDraftFailureRequests({ draftBody }),
  ]
}
async function assertFailingRoutes({ port }) {
  for (const item of createFailingRequests()) {
    const response = await fetch(`http://127.0.0.1:${port}${item.path}`, {
      method: item.method,
      headers: item.method === "GET" ? { origin } : mutationHeaders(),
      ...(item.body === undefined ? {} : { body: item.body }),
    })
    assert.equal(response.status, item.expected, `${item.method} ${item.path} must fail safely.`)
    assert.equal(response.headers.get("access-control-allow-origin"), origin)
    assert.equal((await response.text()).includes("private operation detail"), false)
  }
}

async function assertOAuthCallbackFailure({ port }) {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback?state=state&code=code`,
    { redirect: "manual" },
  )
  assert.equal(response.status, 303)
  assert.equal(response.headers.get("location"), `${origin}/youtube-manager?youtubeManager=authorization_failed&youtubeManagerErrorCode=YOUTUBE_MANAGER_OAUTH_CALLBACK_FAILED`)
}

async function assertLogoutRejectsInvalidCsrf({ port }) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
    method: "DELETE",
    headers: {
      ...mutationHeaders(),
      "x-csrf-token": "wrong-token",
    },
  })
  assert.equal(response.status, 403)
  assert.equal(response.headers.get("access-control-allow-origin"), origin)
}

test("maps Google and repository failures to safe HTTP responses", async () => {
  await withServer({
    serverOptions: createFailingRouteOptions(),
    run: async (port) => {
      await assertFailingRoutes({ port })
      await assertOAuthCallbackFailure({ port })
      await assertLogoutRejectsInvalidCsrf({ port })
    },
  })
})

test("rejects unsupported API content types and oversized JSON bodies", async () => {
  await withServer({
    serverOptions: {
      createDraft: async () => ({ id: "must-not-run" }),
    },
    run: async (port) => {
      const unsupported = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: {
          ...mutationHeaders(),
          "content-type": "text/plain",
        },
        body: "{}",
      })
      assert.equal(unsupported.status, 415)

      const maximumUnicodeBody = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          accountId: "account-1",
          videoUrl: "https://youtu.be/abcdefghijk",
          body: "😀".repeat(5_000),
        }),
      })
      assert.equal(maximumUnicodeBody.status, 201)

      const oversized = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/drafts`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          accountId: "account-1",
          videoUrl: "https://youtu.be/abcdefghijk",
          body: "x".repeat(65_600),
        }),
      })
      assert.equal(oversized.status, 413)
    },
  })
})

test("returns a safe native failure code without exposing private exception details", async () => {
  const storageFailure = Object.assign(new Error("unable to open C:\\Users\\operator\\private.db with access_token=secret"), {
    code: "SQLITE_CANTOPEN",
  })
  await withServer({
    serverOptions: {
      listAccounts: async () => {
        throw storageFailure
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/accounts`, {
        headers: { origin },
      })
      assert.equal(response.status, 503)
      const body = await response.json()
      assert.equal(body.error.code, "ACCOUNTS_UNAVAILABLE")
      assert.equal(body.error.reason, "SQLITE_CANTOPEN: unable to open [redacted path] with access_token=[redacted]",
        "The response should expose the actual sanitized failure reason.")
      assert.equal(JSON.stringify(body).includes("C:\\\\Users\\\\operator") , false,
        "The response must not disclose an absolute filesystem path.")
      assert.equal(JSON.stringify(body).includes("access_token=secret"), false,
        "The response must not disclose credential material.")
    },
  })
})

test("keeps unexpected request failure diagnostics readable by the configured Dashboard origin", async () => {
  const failure = new Error("unable to open C:\\Users\\operator\\youtube.db")
  await withServer({
    serverOptions: {
      resolveSession: async () => Object.defineProperty({}, "ownerId", {
        get() {
          throw failure
        },
      }),
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin,
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(response.status, 500)
      assert.equal(response.headers.get("access-control-allow-origin"), origin)
      const body = await response.json()
      assert.equal(body.error.code, "YOUTUBE_MANAGER_REQUEST_FAILED")
      assert.equal(body.error.reason, "unable to open [redacted path]")
      assert.equal(JSON.stringify(body).includes("C:\\\\Users"), false)
    },
  })
})

test("reports disconnected database readiness with a feature-owned reason", async () => {
  await withServer({
    serverOptions: {
      isReady: () => false,
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/ready`, {
        headers: { origin },
      })
      assert.equal(response.status, 503)
      assert.equal(response.headers.get("access-control-allow-origin"), origin)
      assert.deepEqual(await response.json(), {
        status: "unavailable",
        error: {
          code: "YOUTUBE_MANAGER_NOT_READY",
          message: "YouTube Manager is not ready.",
          reason: "The dedicated YouTube Manager SQLite database is not connected.",
        },
      })
    },
  })
})

test("logs readiness-check exceptions and returns only a safe native failure reason", async () => {
  const readinessError = Object.assign(new Error("unable to open C:\\Users\\operator\\private.db"), {
    code: "SQLITE_CANTOPEN",
  })
  const logs = []
  await withServer({
    serverOptions: {
      isReady: () => {
        throw readinessError
      },
      logger: {
        error(entry) {
          logs.push(entry)
        },
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/ready`, {
        headers: { origin },
      })
      assert.equal(response.status, 503)
      assert.equal(response.headers.get("access-control-allow-origin"), origin)
      const body = await response.json()
      assert.equal(body.error.code, "YOUTUBE_MANAGER_READINESS_CHECK_FAILED")
      assert.equal(body.error.reason, "SQLITE_CANTOPEN: unable to open [redacted path]")
      assert.equal(JSON.stringify(body).includes("C:\\\\Users"), false)
    },
  })
  assert.equal(logs.length, 1)
  assert.equal(logs[0].error.name, "Error")
  assert.equal(logs[0].errorCode, "SQLITE_CANTOPEN")
  assert.equal(logs[0].error.code, "SQLITE_CANTOPEN")
  assert.equal(logs[0].error.message, "unable to open [redacted path]",
    "The safe summary must preserve only the sanitized diagnostic message.")
  assert.notEqual(logs[0].error, readinessError,
    "The logger must never receive the raw native Error object.")
})
