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
