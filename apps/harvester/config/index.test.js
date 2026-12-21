import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "./index.js"

test("keeps local SQLite Trading History opt-in independently from MongoDB Ledger", () => {
  assert.equal(appConfig.components.localTradingHistory.enabled, false)
  assert.equal(appConfig.components.ledger.enabled, true)
})
