import assert from "node:assert/strict"
import test from "node:test"
import { PROVIDER_TYPES } from "./provider-types.js"

test("exposes immutable canonical provider types", () => {
  assert.deepEqual(PROVIDER_TYPES, {
    BINANCE: "binance",
  })
  assert.equal(Object.isFrozen(PROVIDER_TYPES), true)
})
