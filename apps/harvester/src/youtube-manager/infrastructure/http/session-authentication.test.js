import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

async function withServer({ run, serverOptions = {} }) {
  const { server } = createYoutubeManagerServer(serverOptions)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    await run(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("session inspection rejects requests without a trusted local Dashboard origin", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`)
      assert.equal(response.status, 403, "Session creation must require a trusted local Dashboard origin.")
      assert.deepEqual(await response.json(), {
        error: {
          code: "ORIGIN_REJECTED",
          message: "The request origin is not allowed.",
        },
      }, "Unauthenticated session responses must use the stable safe error contract.")
      assert.equal(response.headers.get("cache-control"), "no-store", "Authentication responses must never be cached.")
      assert.equal(response.headers.get("access-control-allow-origin"), null, "An untrusted origin must not receive CORS access.")
    },
  })
})

test("fails closed when asynchronous session storage is unavailable", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(response.status, 503, "Session storage failures must not be treated as unauthenticated or authenticated.")
      assert.deepEqual(await response.json(), {
        error: {
          code: "SESSION_UNAVAILABLE",
          message: "The local session could not be checked.",
          reason: "The underlying operation failed. See the Harvester log entry for component=youtube-manager to inspect the cause.",
        },
      })
      assert.equal(response.headers.get("cache-control"), "no-store")
    },
    serverOptions: {
      resolveSession: async () => {
        throw new Error("private session storage details")
      },
    },
  })
})

test("resolves authenticated sessions asynchronously before returning identity state", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(response.status, 200, "A successfully resolved asynchronous local session must be accepted.")
      assert.deepEqual(await response.json(), { authenticated: true }, "The session endpoint must expose authentication state without returning the owner identifier.")
    },
    serverOptions: {
      resolveSession: async () => ({ ownerId: "local-owner" }),
    },
  })
})

test("requires a matching double-submit CSRF token before logout and revokes valid sessions", async () => {
  const csrfToken = "csrf-token-for-logout-test-0123456789"
  const csrfHash = createHash("sha256").update(csrfToken).digest("base64url")
  let revoked = false
  await withServer({
    serverOptions: {
      resolveSession: async () => ({ ownerId: "local-owner",
csrfHash }),
      revokeSession: async () => {
        revoked = true
        return true
      },
    },
    run: async (port) => {
      const rejected = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        method: "DELETE",
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
          cookie: `youtube_manager_session=opaque-session-token-0123456789; youtube_manager_csrf=${csrfToken}`,
          "x-csrf-token": "wrong-token",
        },
      })
      assert.equal(rejected.status, 403)
      assert.equal(revoked, false, "A request without a matching CSRF token must not revoke the session.")

      const accepted = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        method: "DELETE",
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
          cookie: `youtube_manager_session=opaque-session-token-0123456789; youtube_manager_csrf=${csrfToken}`,
          "x-csrf-token": csrfToken,
        },
      })
      assert.equal(accepted.status, 200)
      assert.deepEqual(await accepted.json(), { authenticated: false })
      assert.equal(revoked, true)
      assert.match(accepted.headers.get("set-cookie") ?? "", /Max-Age=0/)
    },
  })
})
