import assert from "node:assert/strict"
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

test("pairs a local Dashboard origin and issues an opaque HttpOnly session with a CSRF token", async () => {
  let receivedPairing
  await withServer({
    serverOptions: {
      pairSession: async (input) => {
        receivedPairing = input
        return {
          sessionId: "opaque-session-secret-0123456789abcdef",
          csrfToken: "csrf-token-value-12345678901234567890",
          maxAgeSeconds: 1800,
        }
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/pairing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
        },
        body: JSON.stringify({
          pairingCode: "one-time-pairing-code-0123456789abcdef",
        }),
      })
      assert.equal(response.status, 200, "A valid pairing request from the configured local Dashboard origin must establish a session.")
      assert.deepEqual(await response.json(), {
        authenticated: true,
        csrfToken: "csrf-token-value-12345678901234567890",
      }, "Pairing must return only the CSRF token and authentication state, never the session identifier.")
      const cookie = response.headers.get("set-cookie") ?? ""
      assert.match(cookie, /youtube_manager_session=opaque-session-secret-0123456789abcdef/, "Pairing must issue the opaque session cookie.")
      assert.match(cookie, /HttpOnly/i, "The session cookie must be inaccessible to browser JavaScript.")
      assert.match(cookie, /SameSite=Strict/i, "The session cookie must reject cross-site requests.")
      assert.match(cookie, /Secure/i, "The session cookie must be marked Secure.")
      assert.equal(cookie.split(",")[0].includes("csrf-token-value-12345678901234567890"), false, "The CSRF token must not be embedded in the HttpOnly session cookie.")
      assert.match(cookie, /youtube_manager_csrf=csrf-token-value-12345678901234567890/, "The readable CSRF cookie must be separate from the HttpOnly session cookie.")
      assert.deepEqual(receivedPairing, {
        pairingCode: "one-time-pairing-code-0123456789abcdef",
        origin: "http://127.0.0.1:4200",
        host: `127.0.0.1:${port}`,
        fetchSite: "same-site",
      }, "The pairing use case must receive the validated request context and submitted one-time code.")
    },
  })
})

test("rejects a foreign origin before invoking the local pairing use case", async () => {
  let pairingAttempted = false
  await withServer({
    serverOptions: {
      pairSession: async () => {
        pairingAttempted = true
        return {
          sessionId: "must-not-be-issued",
          csrfToken: "must-not-be-issued",
          maxAgeSeconds: 1800,
        }
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/pairing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({
          pairingCode: "stolen-code",
        }),
      })
      assert.equal(response.status, 403, "A pairing request from a foreign origin must be rejected.")
      assert.equal(pairingAttempted, false, "The pairing use case must not receive a request rejected by the HTTP trust boundary.")
      assert.equal(response.headers.get("set-cookie"), null, "A rejected origin must never receive a session cookie.")
    },
  })
})
