import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

async function withServer(run) {
  const service = createYoutubeManagerServer()
  service.server.listen(0, "127.0.0.1")
  await once(service.server, "listening")
  try {
    await run(service.server.address().port)
  } finally {
    await new Promise((resolve) => service.server.close(resolve))
  }
}

test("reports liveness and readiness without exposing configuration", async () => {
  await withServer(async (port) => {
    for (const path of ["/health/live", "/health/ready"]) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { status: "ok" })
      assert.equal(response.headers.get("cache-control"), "no-store")
      assert.equal(response.headers.get("access-control-allow-origin"), null)
    }
  })
})

test("supports HEAD health checks without a response body", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/health/live`, { method: "HEAD" })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "")
  })
})

test("returns a JSON 404 for unknown routes", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/unknown`)
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), {
      error: {
        code: "NOT_FOUND",
        message: "The requested resource was not found.",
      },
    })
  })
})

test("rejects unsupported methods without executing a route", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/health/live`, {
      method: "POST",
    })
    assert.equal(response.status, 405)
    assert.equal(response.headers.get("allow"), "GET, HEAD")
  })
})

test("reports readiness unavailable when the persistent database is not ready", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/health/ready`)
    assert.equal(response.status, 503, "Readiness must fail while the database dependency is unavailable.")
    assert.deepEqual(await response.json(), { status: "unavailable" }, "The readiness response must not expose database details.")
  }, { isReady: () => false })
})
