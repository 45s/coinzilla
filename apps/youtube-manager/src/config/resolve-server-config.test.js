import assert from "node:assert/strict"
import test from "node:test"
import { resolveServerConfig } from "./resolve-server-config.js"

test("uses a loopback-only development default", () => {
  assert.deepEqual(resolveServerConfig({ env: {} }), {
    host: "127.0.0.1",
    port: 4300,
  })
})

test("accepts an explicitly configured deployment host and port", () => {
  assert.deepEqual(resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_HOST: "0.0.0.0",
      YOUTUBE_MANAGER_PORT: "4312",
    },
  }), {
    host: "0.0.0.0",
    port: 4312,
  })
})

test("rejects a non-object environment", () => {
  assert.throws(() => resolveServerConfig({ env: null }), /env must be an object/)
})

test("rejects an empty host", () => {
  assert.throws(
    () => resolveServerConfig({ env: { YOUTUBE_MANAGER_HOST: "" } }),
    /YOUTUBE_MANAGER_HOST/,
  )
})

test("rejects malformed and out-of-range ports", () => {
  for (const port of ["abc", "-1", "65536", "1.5", ""]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_PORT: port } }),
      /YOUTUBE_MANAGER_PORT/,
    )
  }
})
