import assert from "node:assert/strict"
import test from "node:test"
import { latchLegacyPositionReducerSubmissionFailure } from "./latch-submission-failure.js"

test("fails closed when the durable global STOP workflow is unavailable", async () => {
  const result = await latchLegacyPositionReducerSubmissionFailure({
    order: {
      clientOrderId: "lpr-order-1",
    },
    reason: "SUBMISSION_UNKNOWN",
  })
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /durable global STOP workflow/)
})

test("latches durable STOP with immutable order identity and diagnostic reason", async () => {
  const calls = []
  const result = await latchLegacyPositionReducerSubmissionFailure({
    legacyPositionReducerStopWorkflow: {
      latch: async (input) => {
        calls.push(input)
        return {
          ok: true,
          data: {
            durable: true,
          },
        }
      },
    },
    order: {
      clientOrderId: "lpr-order-1",
      brokerOrderId: "broker-1",
    },
    reason: "SUBMISSION_UNKNOWN",
    error: new Error("broker outcome is unknown"),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(calls[0].orderIdentity, {
    clientOrderId: "lpr-order-1",
    brokerOrderId: "broker-1",
  })
  assert.match(calls[0].explanation, /SUBMISSION_UNKNOWN.*broker outcome is unknown/)
})
