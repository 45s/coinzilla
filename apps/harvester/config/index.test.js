import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "./index.js"

test("enables local SQLite Trading History independently from MongoDB Ledger", () => {
  assert.equal(appConfig.components.localTradingHistory.enabled, true)
  assert.equal(appConfig.components.ledger.enabled, true)
})
