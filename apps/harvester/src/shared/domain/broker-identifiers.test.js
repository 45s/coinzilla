import assert from "node:assert/strict"
import test from "node:test"
import { BROKER_IDS } from "./broker-identifiers.js"

test("exposes immutable strategy broker selectors", () => {
  assert.deepEqual(BROKER_IDS, {
    BINANCE: "binance",
  })
  assert.equal(Object.isFrozen(BROKER_IDS), true)
})
