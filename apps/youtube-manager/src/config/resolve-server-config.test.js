import assert from "node:assert/strict"
import test from "node:test"
import { resolveServerConfig } from "./resolve-server-config.js"

test("uses a loopback-only development default", () => {
  assert.deepEqual(resolveServerConfig({ env: {} }), {
    host: "127.0.0.1",
    port: 4300,
    databaseFilename: "./data/youtube-manager.sqlite",
    databaseTimeout: 5_000,
  })
})

test("accepts an explicitly configured deployment host and port", () => {
  assert.deepEqual(resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_HOST: "0.0.0.0",
      YOUTUBE_MANAGER_PORT: "4312",
      YOUTUBE_MANAGER_DATABASE_PATH: "/var/lib/youtube-manager/manager.sqlite",
      YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS: "12000",
    },
  }), {
    host: "0.0.0.0",
    port: 4312,
    databaseFilename: "/var/lib/youtube-manager/manager.sqlite",
    databaseTimeout: 12_000,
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

test("rejects an empty or whitespace-padded database path", () => {
  for (const filename of ["", " ./manager.sqlite", "./manager.sqlite "]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_DATABASE_PATH: filename } }),
      /YOUTUBE_MANAGER_DATABASE_PATH/,
      "The SQLite database path must be explicit and free of accidental surrounding whitespace.",
    )
  }
})

test("rejects invalid SQLite lock timeouts", () => {
  for (const timeout of ["-1", "1.5", "60001", ""]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS: timeout } }),
      /YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS/,
      "The SQLite busy timeout must be a bounded non-negative integer.",
    )
  }
})
