import test from "node:test"
import assert from "node:assert/strict"
import { createGridOrderManager } from "./order-submission-workflow.js"

test("exposes an immutable order manager facade", () => {
  const manager = createGridOrderManager({ context: {} })
  assert.equal(typeof manager.placeOrder, "function")
  assert.equal(Object.isFrozen(manager), true)
})
