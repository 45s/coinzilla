import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

async function withServer({ serverOptions = {}, run }) {
  const { server } = createYoutubeManagerServer(serverOptions)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    await run(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("creates a local session on the first same-origin session request", async () => {
  let createCount = 0
  await withServer({
    serverOptions: {
      createSession: async () => {
        createCount += 1
        return {
          sessionId: "opaque-session-secret-0123456789abcdef",
          csrfToken: "csrf-token-value-12345678901234567890",
          maxAgeSeconds: 1800,
        }
      },
      resolveSession: async (request) => request.headers.cookie
        ? {
          ownerId: "local-owner",
          csrfHash: "unused-test-hash",
        }
        : null,
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
        },
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        authenticated: true,
        csrfToken: "csrf-token-value-12345678901234567890",
      })
      const cookie = response.headers.getSetCookie?.().join(",") ?? response.headers.get("set-cookie") ?? ""
      assert.match(cookie, /youtube_manager_session=opaque-session-secret-0123456789abcdef/)
      assert.match(cookie, /HttpOnly/i)
      assert.match(cookie, /SameSite=Strict/i)
      assert.match(cookie, /youtube_manager_csrf=csrf-token-value-12345678901234567890/)
      assert.equal(createCount, 1)
    },
  })
})

test("rejects a foreign origin before creating a local session", async () => {
  let createCount = 0
  await withServer({
    serverOptions: {
      createSession: async () => {
        createCount += 1
        return {
          sessionId: "must-not-be-issued",
          csrfToken: "must-not-be-issued",
          maxAgeSeconds: 1800,
        }
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/session`, {
        headers: {
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
      })
      assert.equal(response.status, 403)
      assert.equal(response.headers.get("set-cookie"), null)
      assert.equal(createCount, 0)
    },
  })
})

test("does not expose the retired pairing endpoint", async () => {
  let createCount = 0
  await withServer({
    serverOptions: {
      createSession: async () => {
        createCount += 1
        return {
          sessionId: "unused-session-token-0123456789abcdef",
          csrfToken: "unused-csrf-token-0123456789abcdef",
          maxAgeSeconds: 1800,
        }
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, { method: "POST" })
      assert.equal(response.status, 404)
      assert.equal(createCount, 0)
    },
  })
})
