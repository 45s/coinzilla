import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

const origin = "http://127.0.0.1:4200"
const csrfToken = "oauth-route-csrf-token-01234567890123456789"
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

function csrfHeaders() {
  return {
    origin,
    "sec-fetch-site": "same-site",
    cookie: `youtube_manager_session=opaque-session-012345678901234567890123; youtube_manager_csrf=${csrfToken}`,
    "x-csrf-token": csrfToken,
  }
}

test("starts OAuth only for the authenticated owner with a valid CSRF token", async () => {
  let received
  await withServer({
    serverOptions: {
      beginOAuthAuthorization: async (input) => {
        received = input
        return { authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque" }
      },
    },
    run: async (port) => {
      const rejected = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/authorize`, {
        method: "POST",
        headers: { ...csrfHeaders(),
"x-csrf-token": "wrong-token" },
      })
      assert.equal(rejected.status, 403)

      const accepted = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/authorize`, {
        method: "POST",
        headers: csrfHeaders(),
      })
      assert.equal(accepted.status, 200)
      assert.deepEqual(await accepted.json(), {
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque",
      })
      assert.deepEqual(received, { ownerId: "local-owner",
dashboardOrigin: origin })
    },
  })
})

test("lists only the authenticated owner's safe account metadata", async () => {
  let owner
  await withServer({
    serverOptions: {
      listAccounts: async (input) => {
        owner = input.ownerId
        return [{ id: "account-1",
email: "person@example.com",
status: "connected" }]
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/accounts`, {
        headers: { origin },
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        accounts: [{ id: "account-1",
email: "person@example.com",
status: "connected" }],
      })
      assert.equal(owner, "local-owner")
    },
  })
})

test("disconnects only an owner-scoped account after CSRF validation", async () => {
  let received
  await withServer({
    serverOptions: {
      disconnectAccount: async (input) => {
        received = input
        return true
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/accounts/account-1`, {
        method: "DELETE",
        headers: csrfHeaders(),
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { disconnected: true })
      assert.deepEqual(received, { ownerId: "local-owner",
accountId: "account-1" })
    },
  })
})

test("returns OAuth callbacks only to the Dashboard origin bound to the consumed state", async () => {
  let received
  await withServer({
    serverOptions: {
      completeOAuthAuthorization: async (input) => {
        received = input
        return { accountId: "account-1",
dashboardOrigin: "http://localhost:4200" }
      },
    },
    run: async (port) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback?state=state-value&code=authorization-code`,
        { redirect: "manual" },
      )
      assert.equal(response.status, 303)
      assert.equal(response.headers.get("location"), "http://localhost:4200/youtube-manager?youtubeManager=connected")
      assert.deepEqual(received, {
        state: "state-value",
        code: "authorization-code",
        error: null,
      })
    },
  })
})

test("returns OAuth failures to the exact Dashboard origin bound to the consumed state", async () => {
  await withServer({
    serverOptions: {
      allowedDashboardOrigins: [origin, "http://localhost:4200"],
      completeOAuthAuthorization: async () => {
        throw Object.assign(new Error("Google authorization was denied."), {
          code: "OAUTH_ACCESS_DENIED",
          dashboardOrigin: "http://localhost:4200",
        })
      },
    },
    run: async (port) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback?state=state-value&error=access_denied`,
        { redirect: "manual" },
      )
      assert.equal(response.status, 303)
      assert.equal(response.headers.get("location"),
        "http://localhost:4200/youtube-manager?youtubeManager=authorization_failed&youtubeManagerErrorCode=OAUTH_ACCESS_DENIED")
    },
  })
})

test("never redirects OAuth callback to an untrusted origin", async () => {
  await withServer({
    serverOptions: {
      completeOAuthAuthorization: async () => ({
        accountId: "account-1",
        dashboardOrigin: "https://attacker.example",
      }),
    },
    run: async (port) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback?state=state-value&code=authorization-code`,
        { redirect: "manual" },
      )
      assert.equal(response.headers.get("location"), `${origin}/youtube-manager?youtubeManager=connected`)
    },
  })
})
