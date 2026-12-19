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
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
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
      const cookie = response.headers.getSetCookie?.().join(",") ?? response.headers.get("set-cookie") ?? ""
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
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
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

test("preflights only an allowed local Dashboard origin and requested API headers", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "OPTIONS",
        headers: {
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      })
      assert.equal(response.status, 204)
      assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:4200")
      assert.equal(response.headers.get("access-control-allow-credentials"), "true")
      assert.equal(response.headers.get("access-control-allow-headers"), "content-type, x-csrf-token")
    },
  })
})

test("rejects an invalid Fetch Metadata context before reading the pairing code", async () => {
  let attempted = false
  await withServer({
    serverOptions: {
      pairSession: async () => {
        attempted = true
        return null
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({ pairingCode: "local-pairing-secret-0123456789-abcdef" }),
      })
      assert.equal(response.status, 403)
      assert.equal(attempted, false)
    },
  })
})

test("rejects malformed, oversized and non-JSON pairing requests", async () => {
  await withServer({
    serverOptions: { pairSession: async () => null },
    run: async (port) => {
      const base = {
        origin: "http://127.0.0.1:4200",
        "sec-fetch-site": "same-site",
      }
      const unsupported = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers: { ...base,
"content-type": "text/plain" },
        body: "no",
      })
      assert.equal(unsupported.status, 415)

      const malformed = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers: { ...base,
"content-type": "application/json" },
        body: "{",
      })
      assert.equal(malformed.status, 400)

      const oversized = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers: { ...base,
"content-type": "application/json" },
        body: JSON.stringify({ pairingCode: "x".repeat(5_000) }),
      })
      assert.equal(oversized.status, 413)
    },
  })
})

test("fails closed when pairing is disabled, rejects bad codes and hides use-case failures", async () => {
  await withServer({
    run: async (port) => {
      const headers = {
        "content-type": "application/json",
        origin: "http://127.0.0.1:4200",
        "sec-fetch-site": "same-site",
      }
      const disabled = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers,
        body: JSON.stringify({ pairingCode: "local-pairing-secret-0123456789-abcdef" }),
      })
      assert.equal(disabled.status, 503)
    },
  })
  await withServer({
    serverOptions: { pairSession: async () => null },
    run: async (port) => {
      const headers = {
        "content-type": "application/json",
        origin: "http://127.0.0.1:4200",
        "sec-fetch-site": "same-site",
      }
      const invalidCode = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers,
        body: JSON.stringify({ pairingCode: "short" }),
      })
      assert.equal(invalidCode.status, 400)
      const rejectedCode = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers,
        body: JSON.stringify({ pairingCode: "local-pairing-secret-0123456789-abcdef" }),
      })
      assert.equal(rejectedCode.status, 401)
    },
  })
  await withServer({
    serverOptions: {
      pairSession: async () => {
        throw new Error("private pairing failure")
      },
    },
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/pairing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:4200",
          "sec-fetch-site": "same-site",
        },
        body: JSON.stringify({ pairingCode: "local-pairing-secret-0123456789-abcdef" }),
      })
      assert.equal(response.status, 503)
      assert.equal((await response.text()).includes("private pairing failure"), false)
    },
  })
})
