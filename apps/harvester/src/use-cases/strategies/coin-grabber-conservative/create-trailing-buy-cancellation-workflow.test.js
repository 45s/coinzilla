import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createTrailingBuyCancellationWorkflow } from "./create-trailing-buy-cancellation-workflow.js"

function createHarness(overrides = {}) {
  const calls = []
  const error = new Error("Trailing BUY cancellation outcome is unknown")
  const context = {
    ensureCancellationEligible: async () => ({ ok: true }),
    publishDurableIntent: async () => ({ ok: true }),
    cancelOrderWithOperationalState: async () => {
      calls.push("BROKER_CANCEL")
      throw error
    },
    markCancellationUnknown: async ({ reason }) => {
      calls.push(reason)
      return {
        ok: false,
        errors: [error],
      }
    },
    pause: async ({ reason }) => calls.push(reason),
    ...overrides,
  }
  const workflow = createTrailingBuyCancellationWorkflow({
    matchesOwnedBuyExecutionIdentity: () => true,
  })
  return {
    calls,
    context,
    error,
    workflow,
  }
}

nodeTest("trailing BUY cancellation refuses broker mutation when cancellation eligibility fails", async () => {
  const eligibilityError = new Error("Cancellation is not eligible")
  const { calls, context, workflow } = createHarness({
    ensureCancellationEligible: async () => ({
      ok: false,
      errors: [eligibilityError],
    }),
  })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    order: { side: "BUY" },
  })

  assert.equal(result.ok, false)
  assert.deepEqual(calls, [])
})

nodeTest("trailing BUY cancellation pauses when durable cancellation intent is not committed", async () => {
  const intentError = new Error("Cancellation intent was not durable")
  const { calls, context, workflow } = createHarness({
    publishDurableIntent: async () => ({
      ok: false,
      errors: [intentError],
    }),
  })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    order: { side: "BUY" },
  })

  assert.equal(result.ok, false)
  assert.deepEqual(calls, ["TRAILING_BUY_CANCEL_INTENT_NOT_DURABLE"])
})

nodeTest("trailing BUY cancellation marks an unknown broker outcome and does not continue", async () => {
  const { calls, context, workflow, error } = createHarness()

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    order: { side: "BUY" },
  })

  assert.equal(result.ok, false)
  assert.deepEqual(calls, [
    "BROKER_CANCEL",
    "TRAILING_BUY_CANCELLATION_UNCONFIRMED",
  ])
  assert.equal(result.errors[0], error)
})
