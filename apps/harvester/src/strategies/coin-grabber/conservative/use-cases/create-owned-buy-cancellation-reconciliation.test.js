import assert from "node:assert/strict"
import test from "node:test"
import {
  createBuyCancellationFailure,
  publishOwnedBuyCancellationResult,
} from "./create-owned-buy-cancellation-reconciliation.js"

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

test("returns a typed failure when a BUY order reaches another terminal state during cancellation", () => {
  let publishedFailure
  const reconciledOrder = {
    market: { symbol: "ADAUSDT" },
    side: "BUY",
    clientOrderId: "shutdown-buy-2",
    brokerOrderId: "broker-buy-2",
    status: "FILLED",
  }
  const result = publishOwnedBuyCancellationResult({
    context: {
      publishOrderCancelled: () => {
        throw new Error("A FILLED order must not be published as cancelled.")
      },
      publishOrderCancelFailed: (failure) => {
        publishedFailure = failure
      },
    },
    reconciledOrder,
    fills: { data: { reconciled: 1 } },
    reasonPrefix: "SHUTDOWN",
  })

  assert.equal(result.ok, false, "A FILLED terminal state must not be reported as successful cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE", "The failure must expose its stable terminal-state code.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INTERRUPTED_BY_FILLED", "The failure must expose the exact shutdown decision reason.")
  assert.match(result.explanation, /^REASON: /, "The failure must explain why cancellation was not successful.")
  assert.equal(publishedFailure.error, result.errors[0], "The failure event must carry the same typed error returned to the workflow.")
})

