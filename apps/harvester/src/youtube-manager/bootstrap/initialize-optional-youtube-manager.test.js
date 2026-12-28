import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import { initializeOptionalYoutubeManager } from "./initialize-optional-youtube-manager.js"

test("reports missing pairing configuration as an explicit optional-feature diagnostic", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: {},
    logger: { warn() {} },
  })

  assert.equal(result.feature, null,
    "YouTube must remain optional when pairing is not configured.")
  assert.deepEqual(result.availability, {
    state: "unavailable",
    dashboardOrigins: ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
    error: {
      code: "YOUTUBE_MANAGER_PAIRING_CODE_NOT_CONFIGURED",
      message: "YouTube Manager pairing is not configured.",
      reason: "Set YOUTUBE_MANAGER_PAIRING_CODE to a deployment-managed secret containing 32–512 characters.",
    },
  }, "The API must expose the exact safe configuration reason instead of a generic unavailable response.")
})

test("retains configured loopback Dashboard origins when optional initialization is unavailable", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: {
      YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "http://localhost:4300,http://127.0.0.1:4300",
    },
    logger: { warn() {} },
  })
  assert.deepEqual(result.availability.dashboardOrigins, [
    "http://localhost:4300",
    "http://127.0.0.1:4300",
  ])
  assert.equal(result.availability.error.code, "YOUTUBE_MANAGER_PAIRING_CODE_NOT_CONFIGURED")
})

test("falls back to default loopback Dashboard origins when the origin configuration itself is invalid", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: {
      YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "https://dashboard.example",
    },
    logger: { warn() {} },
  })
  assert.deepEqual(result.availability.dashboardOrigins, [
    "http://127.0.0.1:4200",
    "http://localhost:4200",
    "http://[::1]:4200",
  ])
})

test("preserves typed initialization failure identity and cause in safe availability diagnostics", async () => {
  const cause = Object.assign(new Error("unable to open database file"), {
    code: "SQLITE_CANTOPEN",
  })
  const initializationError = new SystemCustomError("YouTube database could not be opened.", {
    code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
    context: { stage: "database-open" },
    cause,
  })
  const logs = []
  const result = await initializeOptionalYoutubeManager({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: "a".repeat(40),
    },
    createFeature: async () => {
      throw initializationError
    },
    logger: {
      warn(entry) {
        logs.push(entry)
      },
    },
  })

  assert.equal(result.feature, null,
    "An optional YouTube initialization failure must not prevent the existing Harvester API from starting.")
  assert.deepEqual(result.availability, {
    state: "unavailable",
    dashboardOrigins: ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
    error: {
      code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
      message: "YouTube database could not be opened.",
      reason: "SQLITE_CANTOPEN: unable to open database file",
    },
  }, "The unavailable API response must retain the owning error code and actionable safe reason.")
  assert.equal(logs.length, 1,
    "One initialization failure must produce exactly one actionable structured warning.")
  assert.equal(logs[0].error.name, initializationError.name,
    "The structured log must retain the concrete feature-owned error identity.")
  assert.equal(logs[0].error.code, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
  assert.equal(logs[0].error.cause.code, "SQLITE_CANTOPEN",
    "The safe error summary must preserve the native cause code.")
  assert.equal(logs[0].error.cause.message, "unable to open database file",
    "The safe error summary must preserve the native cause message.")
  assert.notEqual(logs[0].error, initializationError,
    "The logger must receive a redacted summary, never the raw Error object.")
  assert.equal(logs[0].errorCode, "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED")
  assert.equal(logs[0].stage, "database-open")
})

test("does not expose credential material or filesystem paths in availability diagnostics or logs", async () => {
  const logs = []
  const result = await initializeOptionalYoutubeManager({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: "b".repeat(40),
    },
    createFeature: async () => {
      throw Object.assign(new Error("failed opening C:\\Users\\operator\\private\\youtube.db with access_token=secret Bearer token-value"), {
        code: "SQLITE_CANTOPEN",
      })
    },
    logger: {
      warn(entry) {
        logs.push(entry)
      },
    },
  })

  assert.equal(result.availability.error.code, "YOUTUBE_MANAGER_APPLICATION_INITIALIZATION_FAILED")
  assert.doesNotMatch(JSON.stringify(result.availability), /C:\\\\Users|private|access_token=secret|token-value|youtube\.db/i,
    "User-facing diagnostics must not disclose absolute paths or credential material.")
  assert.doesNotMatch(JSON.stringify(logs), /C:\\\\Users|private|access_token=secret|token-value|youtube\.db/i,
    "Structured logs must use redacted Error summaries instead of raw messages and stacks.")
  assert.match(JSON.stringify(logs), /SQLITE_CANTOPEN/,
    "The structured diagnostic must retain the safe native failure code.")
})

test("distinguishes invalid pairing configuration from an unconfigured optional feature", async () => {
  let createFeatureCalls = 0
  const result = await initializeOptionalYoutubeManager({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: "too-short",
    },
    createFeature: async () => {
      createFeatureCalls += 1
      throw new Error("must not initialize")
    },
    logger: { warn() {} },
  })

  assert.equal(createFeatureCalls, 0,
    "Invalid pairing configuration must fail before database or application initialization.")
  assert.deepEqual(result.availability, {
    state: "unavailable",
    dashboardOrigins: ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
    error: {
      code: "YOUTUBE_MANAGER_PAIRING_CODE_INVALID",
      message: "YouTube Manager pairing configuration is invalid.",
      reason: "YOUTUBE_MANAGER_PAIRING_CODE must contain 32–512 characters.",
    },
  })
})


test("returns a feature-owned request adapter when optional initialization is unavailable", async () => {
  const result = await initializeOptionalYoutubeManager({
    env: {},
    logger: { warn() {} },
  })

  assert.equal(result.feature, null)
  assert.equal(typeof result.requestHandler, "function",
    "The optional feature must own unavailable-route diagnostics even when its database or pairing is unavailable.")
})
