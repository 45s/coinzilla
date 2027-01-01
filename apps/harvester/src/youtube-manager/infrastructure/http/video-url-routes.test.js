import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

const ORIGIN = "http://127.0.0.1:4200"
const CSRF = "shared-video-url-csrf-token-0123456789"
const SESSION = Object.freeze({
  ownerId: "local-owner",
  csrfHash: createHash("sha256").update(CSRF).digest("base64url"),
})

async function withServer({ run, serverOptions }) {
  const service = createYoutubeManagerServer({
    resolveSession: async () => SESSION,
    allowedDashboardOrigins: [ORIGIN],
    ...serverOptions,
  })
  service.server.listen(0, "127.0.0.1")
  await once(service.server, "listening")
  try {
    await run(`http://127.0.0.1:${service.server.address().port}/api/v1/youtube-manager`)
  } finally {
    await new Promise((resolve) => service.server.close(resolve))
  }
}

function readHeaders() {
  return {
    origin: ORIGIN,
    "sec-fetch-site": "same-site",
    cookie: `youtube_manager_csrf=${CSRF}`,
  }
}

function mutationHeaders() {
  return {
    ...readHeaders(),
    "content-type": "application/json",
    "x-csrf-token": CSRF,
  }
}

test("reads the shared video URL for every authenticated browser session", async () => {
  const getSharedVideoUrl = async () => ({
    videoUrl: "https://youtu.be/abcdefghijk",
    revision: 7,
  })
  await withServer({
    serverOptions: {
      getSharedVideoUrl,
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        headers: readHeaders(),
      })
      assert.equal(response.status, 200, "An authenticated browser must read the installation-wide URL.")
      assert.deepEqual(await response.json(), {
        videoUrl: "https://youtu.be/abcdefghijk",
        revision: 7,
      }, "The route must return only the shared URL and its concurrency revision.")
      assert.equal(response.headers.get("cache-control"), "no-store",
        "The shared URL response must not be cached by intermediaries or browsers.")
    },
  })
})

test("persists a shared URL through the CSRF-protected mutation route", async () => {
  const calls = []
  await withServer({
    serverOptions: {
      setSharedVideoUrl: async (input) => {
        calls.push(input)
        return {
          videoUrl: input.videoUrl,
          revision: input.expectedRevision + 1,
        }
      },
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "https://youtu.be/zyxwvutsrqp",
          expectedRevision: 2,
        }),
      })
      assert.equal(response.status, 200, "A valid owner-authenticated mutation must persist the selected URL.")
      assert.deepEqual(await response.json(), {
        videoUrl: "https://youtu.be/zyxwvutsrqp",
        revision: 3,
      }, "The route must return the authoritative persisted revision.")
      assert.deepEqual(calls, [{
        ownerId: "local-owner",
        videoUrl: "https://youtu.be/zyxwvutsrqp",
        expectedRevision: 2,
      }], "The mutation must be scoped to the authenticated local owner.")
    },
  })
})

test("rejects missing CSRF and malformed shared URL payloads", async () => {
  await withServer({
    serverOptions: {
      setSharedVideoUrl: async () => {
        throw new Error("Must not execute.")
      },
    },
    run: async (baseUrl) => {
      const missingCsrf = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: {
          ...readHeaders(),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          videoUrl: "",
          expectedRevision: 0,
        }),
      })
      assert.equal(missingCsrf.status, 403, "A shared URL mutation without CSRF proof must be rejected.")
      const invalid = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "x".repeat(2049),
          expectedRevision: 0,
        }),
      })
      assert.equal(invalid.status, 400, "Oversized shared URL input must be rejected before persistence.")
      const controlCharacter = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: `https://youtu.be/abc${String.fromCharCode(10)}123`,
          expectedRevision: 0,
        }),
      })
      assert.equal(controlCharacter.status, 400,
        "Control characters must be rejected before persistence.")
    },
  })
})

test("allows the authenticated PUT resource through exact-origin CORS preflight", async () => {
  await withServer({
    serverOptions: {
      setSharedVideoUrl: async ({ videoUrl }) => ({
        videoUrl,
        revision: 1,
      }),
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        method: "OPTIONS",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-site",
          "access-control-request-method": "PUT",
          "access-control-request-headers": "content-type,x-csrf-token",
        },
      })
      assert.equal(response.status, 204, "A valid same-site browser PUT preflight must be accepted.")
      assert.match(response.headers.get("access-control-allow-methods") ?? "", /PUT/,
        "CORS must advertise PUT for the shared URL mutation.")
    },
  })
})

test("returns HTTP 409 when another browser has already advanced the URL revision", async () => {
  await withServer({
    serverOptions: {
      setSharedVideoUrl: async () => {
        const error = new Error("stale write")
        error.code = "VIDEO_URL_REVISION_CONFLICT"
        throw error
      },
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "https://youtu.be/abcdefghijk",
          expectedRevision: 0,
        }),
      })
      assert.equal(response.status, 409, "A stale optimistic write must be reported as a conflict.")
      assert.equal((await response.json()).error.code, "VIDEO_URL_REVISION_CONFLICT",
        "The browser must be able to distinguish a stale revision from a storage outage.")
    },
  })
})


test("returns safe unavailable errors when shared URL persistence fails", async () => {
  await withServer({
    serverOptions: {
      getSharedVideoUrl: async () => {
        throw new Error("SQLite read failed.")
      },
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        headers: readHeaders(),
      })
      const body = await response.json()
      assert.equal(response.status, 503, "A failed database read must not be presented as an empty setting.")
      assert.equal(body.error.code, "SHARED_VIDEO_URL_UNAVAILABLE",
        "The API must return a stable shared-setting failure code.")
    },
  })
  await withServer({
    serverOptions: {
      setSharedVideoUrl: async () => {
        throw new Error("SQLite write failed.")
      },
    },
    run: async (baseUrl) => {
      const response = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "https://youtu.be/abcdefghijk",
          expectedRevision: 0,
        }),
      })
      const body = await response.json()
      assert.equal(response.status, 503, "A failed database write must not be reported as saved.")
      assert.equal(body.error.code, "SHARED_VIDEO_URL_UNAVAILABLE",
        "The API must return a stable write failure code.")
    },
  })
})


test("returns unavailable for missing persistence and rejects unsupported methods", async () => {
  await withServer({
    serverOptions: {},
    run: async (baseUrl) => {
      const read = await fetch(`${baseUrl}/video-url`, {
        headers: readHeaders(),
      })
      assert.equal(read.status, 503, "A missing shared-setting reader must fail explicitly.")

      const write = await fetch(`${baseUrl}/video-url`, {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "",
          expectedRevision: 0,
        }),
      })
      assert.equal(write.status, 503, "A missing shared-setting writer must fail explicitly.")

      const unsupported = await fetch(`${baseUrl}/video-url`, {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          videoUrl: "",
          expectedRevision: 0,
        }),
      })
      assert.equal(unsupported.status, 405, "The shared URL resource must reject unsupported HTTP methods.")
    },
  })
})
