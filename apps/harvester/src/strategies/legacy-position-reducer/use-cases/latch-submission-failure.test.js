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

test("preserves non-Error diagnostics and omits incomplete order identity", async () => {
  const calls = []
  const result = await latchLegacyPositionReducerSubmissionFailure({
    legacyPositionReducerStopWorkflow: {
      latch: async (input) => {
        calls.push(input)
        return {
          ok: true,
        }
      },
    },
    order: {
      clientOrderId: "  ",
      brokerOrderId: "broker-without-client",
    },
    reason: "SUBMISSION_UNKNOWN",
    error: {
      code: "NETWORK_UNKNOWN",
    },
  })
  assert.equal(result.ok, true, "The durable STOP result must be returned.")
  assert.equal(calls[0].orderIdentity, undefined, "A broker ID without a client correlation key must not form partial order identity.")
  assert.match(calls[0].explanation, /NETWORK_UNKNOWN/, "Non-Error diagnostic values must be preserved as text.")
})

test("uses the outcome as the fallback diagnostic reason", async () => {
  let latchedInput
  await latchLegacyPositionReducerSubmissionFailure({
    legacyPositionReducerStopWorkflow: {
      latch: async (input) => {
        latchedInput = input
        return {
          ok: true,
        }
      },
    },
    order: {},
    outcome: "UNKNOWN",
  })
  const { explanation } = latchedInput
  assert.match(explanation, /\(UNKNOWN\)/, "The submission outcome must identify the STOP cause when no explicit reason is supplied.")
})
