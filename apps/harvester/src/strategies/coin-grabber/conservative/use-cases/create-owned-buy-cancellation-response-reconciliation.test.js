import assert from "node:assert/strict"
import test from "node:test"
import { validateOwnedBuyCancellationResponse } from "./create-owned-buy-cancellation-response-reconciliation.js"

const order = Object.freeze({
  market: Object.freeze({
    id: "binance:ADAUSDT",
    symbol: "ADAUSDT",
  }),
  side: "BUY",
  clientOrderId: "owned-buy-1",
  brokerOrderId: "broker-buy-1",
})

test("returns a typed, actionable failure for an unconfirmed broker cancellation response", async () => {
  const cause = new Error("broker timeout")
  let failureInput
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      state: {},
      markCancellationFailure: async (input) => {
        failureInput = input
        return {
          ok: false,
          errors: [input.error],
        }
      },
    },
    order,
    result: {
      ok: false,
      errors: [cause],
    },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, cause)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNCONFIRMED")
  assert.equal(failureInput.order, order)
  assert.match(result.explanation, /^REASON: /)
})

test("reports a definite not-sent broker cancellation without treating it as an unknown outcome", async () => {
  let failureInput
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      state: {},
      markCancellationFailure: async (input) => {
        failureInput = input
        return {
          ok: false,
          errors: [input.error],
        }
      },
    },
    order,
    result: {
      ok: false,
      cancellationOutcome: "NOT_SENT",
    },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(failureInput.reasonCode, "SHUTDOWN_BUY_CANCELLATION_NOT_SENT")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_NOT_SENT")
})
