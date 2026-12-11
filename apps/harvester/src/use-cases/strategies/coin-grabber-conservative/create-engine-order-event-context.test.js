import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  latchLegacyPositionReducerSubmissionFailure,
  latchRecoverySellerSubmissionFailure,
} from "./create-engine-order-event-context.js"

nodeTest("latches Legacy Position Reducer submission failures with canonical order identity", async () => {
  const calls = []
  const result = await latchLegacyPositionReducerSubmissionFailure({
    legacyPositionReducerStopWorkflow: {
      latch: async (input) => {
        calls.push(input)
        return {
          ok: true,
          data: { latched: true },
        }
      },
    },
    order: {
      clientOrderId: "lpr-order-1",
      brokerOrderId: "binance-order-1",
    },
    reason: "BROKER_SUBMISSION_UNKNOWN",
    error: new Error("Acknowledgement lost"),
  })
  assert.equal(result.ok, true, "A durable Legacy Position Reducer STOP latch must be returned to the caller.")
  assert.deepEqual(calls, [{
    explanation: "Legacy Position Reducer submission requires operator reconciliation (BROKER_SUBMISSION_UNKNOWN): Acknowledgement lost",
    orderIdentity: {
      clientOrderId: "lpr-order-1",
      brokerOrderId: "binance-order-1",
    },
  }], "The STOP record must retain the exact canonical order identity and failure cause.")
})

nodeTest("fails closed when Legacy Position Reducer failure cannot reach the durable STOP workflow", async () => {
  const result = await latchLegacyPositionReducerSubmissionFailure({
    legacyPositionReducerStopWorkflow: {},
    reason: "BROKER_SUBMISSION_UNKNOWN",
  })
  assert.equal(result.ok, false, "Missing durable STOP capability must not be treated as a successful latch.")
  assert.equal(result.errors[0].message, "Legacy Position Reducer submission failure requires the durable global STOP workflow")
})

nodeTest("keeps the historical Recovery Seller entry point as an explicit compatibility boundary", async () => {
  const calls = []
  const result = await latchRecoverySellerSubmissionFailure({
    recoverySellerStopWorkflow: {
      latch: async (input) => {
        calls.push(input)
        return { ok: true }
      },
    },
    reason: "BROKER_SUBMISSION_UNKNOWN",
  })
  assert.equal(result.ok, true, "Historical Recovery Seller callers must reach the canonical STOP workflow.")
  assert.match(calls[0].explanation, /^Legacy Position Reducer submission requires operator reconciliation/)
})
