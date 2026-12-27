import assert from "node:assert/strict"
import test from "node:test"
import { createBuyCancellationFailure } from "./create-owned-buy-cancellation-reconciliation.js"

test("retains per-market cancellation reason and REASON explanation in failure results", () => {
  const error = Object.assign(new Error("durable cancellation intent failed"), {
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    explanation: "REASON: The Journal did not confirm the cancellation intent.",
  })
  const result = createBuyCancellationFailure({
    error,
    errors: [error],
    pauseReason: error.reasonCode,
    explanation: error.explanation,
  })

  assert.equal(result.ok, false, "A failed cancellation decision must remain a failure result.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The failure result must preserve the stable workflow reason.")
  assert.equal(result.pauseReason, result.reasonCode, "The market pause and failure result must share the same reason.")
  assert.equal(result.explanation, error.explanation, "The failure result must preserve the operator-readable explanation.")
  assert.equal(result.errors[0], error, "The failure result must retain the exact underlying typed error.")
})
