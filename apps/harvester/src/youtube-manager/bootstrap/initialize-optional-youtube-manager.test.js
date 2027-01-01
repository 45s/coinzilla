import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import { initializeOptionalYoutubeManager } from "./initialize-optional-youtube-manager.js"

const DEFAULT_DASHBOARD_ORIGINS = [
  "http://127.0.0.1:4200",
  "http://localhost:4200",
  "http://[::1]:4200",
]

function createDatabaseInitializationError() {
  const cause = Object.assign(new Error("unable to open database file"), { code: "SQLITE_CANTOPEN" })
  return new SystemCustomError("YouTube Manager could not open its dedicated SQLite database.", {
    code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
    context: { stage: "database-open" },
    cause,
  })
}

test("initializes the optional local feature without a pairing secret", async () => {
  const feature = { requestHandler() {} }
  const result = await initializeOptionalYoutubeManager({
    env: { YOUTUBE_MANAGER_PAIRING_CODE: "retired-and-ignored" },
    createFeature: async () => feature,
    logger: { warn() {} },
  })
  assert.equal(result.feature, feature)
  assert.equal(result.availability.state, "available")
  assert.equal(result.availability.error, null)
  assert.deepEqual(result.availability.dashboardOrigins, DEFAULT_DASHBOARD_ORIGINS)
})

test("retains configured loopback Dashboard origins when optional initialization is unavailable", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: { YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "http://localhost:4300,http://127.0.0.1:4300" },
    createFeature: async () => { throw createDatabaseInitializationError() },
    logger: { warn() {} },
  })
  assert.deepEqual(result.availability.dashboardOrigins, [
    "http://localhost:4300",
    "http://127.0.0.1:4300",
  ])
  assert.equal(result.availability.error.code, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
})

test("falls back to default loopback Dashboard origins when the origin configuration is invalid", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: { YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "https://dashboard.example" },
    createFeature: async () => { throw createDatabaseInitializationError() },
    logger: { warn() {} },
  })
  assert.deepEqual(result.availability.dashboardOrigins, DEFAULT_DASHBOARD_ORIGINS)
})

test("preserves typed initialization failure identity and cause in safe availability diagnostics", async () => {
  const initializationError = createDatabaseInitializationError()
  const logs = []
  const result = await initializeOptionalYoutubeManager({
    env: {},
    createFeature: async () => { throw initializationError },
    logger: { warn(entry) { logs.push(entry) } },
  })
  assert.equal(result.feature, null)
  assert.deepEqual(result.availability, {
    state: "unavailable",
    dashboardOrigins: DEFAULT_DASHBOARD_ORIGINS,
    error: {
      code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
      message: "YouTube Manager could not open its dedicated SQLite database.",
      reason: "SQLITE_CANTOPEN: unable to open database file",
    },
  })
  assert.equal(logs.length, 1)
  assert.equal(logs[0].error.name, initializationError.name)
  assert.equal(logs[0].error.code, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
  assert.equal(logs[0].error.cause.code, "SQLITE_CANTOPEN")
  assert.equal(logs[0].error.cause.message, "unable to open database file")
  assert.notEqual(logs[0].error, initializationError)
  assert.equal(logs[0].errorCode, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
  assert.equal(logs[0].stage, "database-open")
})

test("does not expose credential material or filesystem paths in availability diagnostics or logs", async () => {
  const logs = []
  const result = await initializeOptionalYoutubeManager({
    env: {},
    createFeature: async () => {
      throw Object.assign(new Error("failed opening C:\\Users\\operator\\private\\youtube.db with access_token=secret Bearer token-value"), {
        code: "SQLITE_CANTOPEN",
      })
    },
    logger: { warn(entry) { logs.push(entry) } },
  })
  assert.equal(result.availability.error.code, "YOUTUBE_MANAGER_APPLICATION_INITIALIZATION_FAILED")
  assert.doesNotMatch(JSON.stringify(result.availability), /C:\\\\Users|private|access_token=secret|token-value|youtube\\.db/i)
  assert.doesNotMatch(JSON.stringify(logs), /C:\\\\Users|private|access_token=secret|token-value|youtube\\.db/i)
  assert.match(JSON.stringify(logs), /SQLITE_CANTOPEN/)
})

test("returns a feature-owned request adapter when optional initialization is unavailable", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: {},
    createFeature: async () => { throw createDatabaseInitializationError() },
    logger: { warn() {} },
  })
  assert.equal(result.feature, null)
  assert.equal(typeof result.requestHandler, "function")
})