import test from "node:test"
import assert from "node:assert/strict"
import { createSubmittedGridOrderFailure } from "./order-failure.js"

test("marks an unknown submission unresolved until reconciliation", () => {
  const context = {
    settings: { symbol: "BTCUSDT" },
    logger: { error() {},
      debug() {} },
    submissionUnresolved: false,
  }
  const result = createSubmittedGridOrderFailure({
    context,
    submitted: {
      unknown: true,
      error: new Error("broker response timed out"),
      clientOrderId: "client-order-1",
    },
    order: { type: "LIMIT" },
    side: "BUY",
    price: "10",
  })
  assert.equal(result.unknown, true)
  assert.equal(context.submissionUnresolved, true)
  assert.equal(context.unresolvedSubmissionOrder.clientOrderId, "client-order-1")
})
