import assert from "node:assert/strict"
import nodeTest from "node:test"
import { latchRecoverySellerSubmissionFailure } from "./create-conservative-engine-order-event-context.js"

nodeTest("latches Recovery Seller submission failures with canonical order identity", async () => {
  const calls = []
  const result = await latchRecoverySellerSubmissionFailure({
    recoverySellerStopWorkflow: {
      latch: async (input) => {
        calls.push(input)
        return {
          ok: true,
          data: {
            latched: true,
          },
        }
      },
    },
    order: {
      clientOrderId: "rs-order-1",
      brokerOrderId: "binance-order-1",
    },
    reason: "BROKER_SUBMISSION_UNKNOWN",
    error: new Error("Acknowledgement lost"),
  })
  assert.equal(result.ok, true, "A durable Recovery Seller STOP latch must be returned to the caller.")
  assert.deepEqual(calls, [{
    explanation: "Recovery Seller submission requires operator reconciliation (BROKER_SUBMISSION_UNKNOWN): Acknowledgement lost",
    orderIdentity: {
      clientOrderId: "rs-order-1",
      brokerOrderId: "binance-order-1",
    },
  }], "The STOP record must retain the exact canonical order identity and failure cause.")
})

nodeTest("fails closed when Recovery Seller failure cannot reach the durable STOP workflow", async () => {
  const result = await latchRecoverySellerSubmissionFailure({
    recoverySellerStopWorkflow: {},
    reason: "BROKER_SUBMISSION_UNKNOWN",
  })
  assert.equal(result.ok, false, "Missing durable STOP capability must not be treated as a successful latch.")
  assert.equal(result.errors[0].message, "Recovery Seller submission failure requires the durable global STOP workflow")
})
