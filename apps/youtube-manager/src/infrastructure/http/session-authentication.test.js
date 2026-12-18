import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { createYoutubeManagerServer } from "./create-youtube-manager-server.js"

async function withServer(run) {
  const { server } = createYoutubeManagerServer()
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    await run(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("unauthenticated session inspection fails closed without disclosing identity", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/session`)
    assert.equal(response.status, 401, "Session inspection without a valid Coinzilla session must be unauthorized.")
    assert.deepEqual(await response.json(), {
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
      },
    }, "Unauthenticated session responses must use the stable safe error contract.")
    assert.equal(response.headers.get("cache-control"), "no-store", "Authentication responses must never be cached.")
    assert.equal(response.headers.get("access-control-allow-origin"), null, "The session endpoint must not enable permissive CORS.")
  })
})
