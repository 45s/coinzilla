import assert from "node:assert/strict"
import { once } from "node:events"
import { connect } from "node:net"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

async function withServer({ run, serverOptions = {} }) {
  const service = createYoutubeManagerServer(serverOptions)
  service.server.listen(0, "127.0.0.1")
  await once(service.server, "listening")
  try {
    await run(service.server.address().port)
  } finally {
    await new Promise((resolve) => service.server.close(resolve))
  }
}

test("reports liveness and readiness without exposing configuration", async () => {
  await withServer({
    run: async (port) => {
      for (const path of ["/api/v1/youtube-manager/health/live", "/api/v1/youtube-manager/health/ready"]) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`)
        assert.equal(response.status, 200, "Healthy service endpoints must return HTTP 200.")
        assert.deepEqual(await response.json(), { status: "ok" }, "Health responses must expose only a stable status.")
        assert.equal(response.headers.get("cache-control"), "no-store", "Health responses must not be cached.")
        assert.equal(response.headers.get("access-control-allow-origin"), null, "Health endpoints must not enable permissive CORS.")
      }
    },
  })
})

test("supports HEAD health checks without a response body", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/live`, { method: "HEAD" })
      assert.equal(response.status, 200, "HEAD health checks must return the same status as GET.")
      assert.equal(await response.text(), "", "HEAD health checks must not return a response body.")
    },
  })
})

test("returns a JSON 404 for unknown routes", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/unknown`)
      assert.equal(response.status, 404, "Unknown routes must return HTTP 404.")
      assert.deepEqual(await response.json(), {
        error: {
          code: "NOT_FOUND",
          message: "The requested resource was not found.",
        },
      }, "Unknown routes must use the stable JSON error contract.")
    },
  })
})

test("rejects unsupported methods without executing a route", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/live`, {
        method: "POST",
      })
      assert.equal(response.status, 405, "Unsupported methods must return HTTP 405.")
      assert.equal(response.headers.get("allow"), "GET, HEAD", "The Allow header must list the supported health methods.")
    },
  })
})

test("reports readiness unavailable when the persistent database is not ready", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/ready`)
      assert.equal(response.status, 503, "Readiness must fail while the database dependency is unavailable.")
      assert.deepEqual(await response.json(), {
        status: "unavailable",
        error: {
          code: "YOUTUBE_MANAGER_NOT_READY",
          message: "YouTube Manager is not ready.",
          reason: "The dedicated YouTube Manager SQLite database is not connected.",
        },
      }, "Readiness must identify the unavailable feature-owned dependency without exposing filesystem details.")
    },
    serverOptions: { isReady: () => false },
  })
})

test("fails readiness closed when the database readiness probe throws", async () => {
  await withServer({
    run: async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/ready`)
      assert.equal(response.status, 503, "A readiness probe failure must not make the service appear healthy.")
      assert.deepEqual(await response.json(), {
        status: "unavailable",
        error: {
          code: "YOUTUBE_MANAGER_READINESS_CHECK_FAILED",
          message: "YouTube Manager readiness check failed.",
          reason: "The underlying operation failed. See the Harvester log entry for component=youtube-manager to inspect the cause.",
        },
      }, "Probe exceptions must retain a stable error identity without leaking raw exception details.")
    },
    serverOptions: {
      isReady: () => {
        throw new Error("database state unavailable")
      },
    },
  })
})

test("rejects a non-function readiness probe", () => {
  assert.throws(
    () => createYoutubeManagerServer({ isReady: false }),
    /isReady must be a function/,
    "The HTTP server must reject an invalid readiness dependency at composition time.",
  )
})

test("returns a controlled bad-request response for an invalid request target", async () => {
  await withServer({
    run: async (port) => {
      const responsePromise = Promise.withResolvers()
      const socket = connect(port, "127.0.0.1")
      const chunks = []
      socket.on("connect", () => {
        socket.write("GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
      })
      socket.on("data", (chunk) => chunks.push(chunk))
      socket.on("error", responsePromise.reject)
      socket.on("end", () => responsePromise.resolve(Buffer.concat(chunks).toString("utf8")))
      const response = await responsePromise.promise
      assert.match(response, /^HTTP\/1\.1 400 /, "Malformed request targets must receive HTTP 400 without terminating the service.")
      assert.match(response, /"code":"BAD_REQUEST"/, "Malformed request targets must use the stable JSON bad-request error contract.")
      const health = await fetch(`http://127.0.0.1:${port}/api/v1/youtube-manager/health/live`)
      assert.equal(health.status, 200, "The HTTP server must remain available after rejecting a malformed request target.")
    },
  })
})
