import assert from "node:assert/strict"
import test from "node:test"

import { unavailable } from "./ledger-storage-health.js"

test("unavailable Ledger storage exposes stable health and status diagnostics", async () => {
  const result = unavailable({
    code: "LEDGER_MONGODB_NOT_CONFIGURED",
    state: "not_configured",
    providerName: "mongodb",
  })

  assert.equal(result.available, false)
  assert.equal(result.code, "LEDGER_MONGODB_NOT_CONFIGURED")
  assert.equal(result.state, "not_configured")
  assert.equal(result.provider, "mongodb")

  const status = await result.getStorageStatus()
  assert.equal(status.configured, false)
  assert.equal(status.errorCode, "LEDGER_MONGODB_NOT_CONFIGURED")
  assert.equal(status.failedOperation, null)
  assert.equal(status.diagnostic, null)
})


test("unavailable Ledger storage reports diagnostics through the persistence composition", async () => {
  const cause = Object.assign(new Error("provider unavailable"), {
    code: 503,
  })
  const persistenceComposition = {
    reportHealth(...args) {
      const [profile, details] = args
      return {
        profile,
        ...details,
      }
    },
  }
  const result = unavailable({
    code: "LEDGER_SQLITE_HEALTH_CHECK_FAILED",
    state: "unavailable",
    operation: "initialize",
    providerName: "sqlite",
    databaseName: "ledger.db",
    cause,
    persistenceComposition,
  })

  assert.equal(result.health.profile, "ledger")
  assert.equal(result.health.state, "unavailable")
  const status = await result.getStorageStatus()
  assert.equal(status.configured, true)
  assert.equal(status.failedOperation, "initialize")
  assert.equal(status.diagnostic.errorName, "Error")
  assert.equal(status.diagnostic.errorCode, "503")
})


test("disabled Ledger storage uses stable fallback diagnostics", async () => {
  const result = unavailable({
    code: "LEDGER_MONGODB_HEALTH_CHECK_FAILED",
    state: "disabled",
    providerName: null,
    operation: null,
    cause: {
      code: " ",
      message: "provider disabled",
    },
  })
  const status = await result.getStorageStatus()

  assert.equal(result.health.provider, "mongodb")
  assert.equal(status.configured, false)
  assert.equal(status.failedOperation, "initialize")
  assert.equal(status.diagnostic.errorName, "Error")
  assert.equal(status.diagnostic.errorCode, "LEDGER_MONGODB_HEALTH_CHECK_FAILED")
})
