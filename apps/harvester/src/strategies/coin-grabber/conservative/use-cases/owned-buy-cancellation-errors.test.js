import assert from "node:assert/strict"
import test from "node:test"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createCancellationBoundaryError } from "./owned-buy-cancellation-errors.js"

test("builds cancellation boundary errors with safe order context and workflow reason", () => {
  const cause = new Error("Operational State write failed")
  const error = createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
    operation: "persist-operational-state-cancellation-intent",
    order: {
      market: { symbol: "ADAUSDT" },
      side: "BUY",
      clientOrderId: "shutdown-buy-1",
      brokerOrderId: "broker-buy-1",
    },
    reason: "PROCESS_SHUTDOWN",
    reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
    eventName: "harvester.order_cancellation_requested",
    state: {
      registry: {
        getOwnership: () => ({ strategyId: "coin-grabber" }),
      },
    },
    cause,
    explanation: "REASON: Operational State did not confirm the cancellation intent.",
  })

  assert.equal(error.code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE, "The boundary error must retain its stable failure code.")
  assert.equal(error.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The boundary error must retain its workflow decision reason.")
  assert.equal(error.context.component, "ConservativeOrderCancellationWorkflow", "The context must identify its owning component.")
  assert.equal(error.context.operation, "persist-operational-state-cancellation-intent", "The context must identify its failed operation.")
  assert.equal(error.context.eventName, "harvester.order_cancellation_requested", "The context must identify the lifecycle event.")
  assert.equal(error.context.symbol, "ADAUSDT", "The context must identify the affected market.")
  assert.equal(error.context.clientOrderId, "shutdown-buy-1", "The context must identify the affected client order.")
  assert.equal(error.context.strategyId, "coin-grabber", "The context must identify authoritative strategy ownership.")
  assert.equal(error.cause, cause, "The boundary error must preserve the original failure as its cause.")
})
