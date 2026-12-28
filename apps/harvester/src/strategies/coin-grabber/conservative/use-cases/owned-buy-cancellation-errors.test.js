import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createCancellationBoundaryError, createOwnedBuyReconciliationError } from "./owned-buy-cancellation-errors.js"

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


test("creates a stable cancellation error when no order or account state is available", () => {
  const error = createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
    operation: "publish-cancellation-intent",
    reason: "UNRECOGNIZED_REASON",
    reasonSuffix: "NOT_DURABLE",
    explanation: "REASON: Journal intent was not durable.",
  })

  assert.equal(error.reasonCode, "ACCOUNT_INTEGRITY_HALT_NOT_DURABLE")
  assert.equal(error.context.component, "ConservativeOrderCancellationWorkflow")
  assert.equal(error.context.operation, "publish-cancellation-intent")
  assert.equal(error.context.intentReason, "UNRECOGNIZED_REASON")
  assert.equal(Object.hasOwn(error.context, "symbol"), false)
  assert.equal(Object.hasOwn(error.context, "strategyId"), false)
})

test("omits unavailable ownership when the account registry cannot resolve it", () => {
  const order = {
    market: { symbol: "ADAUSDT" },
    side: "BUY",
    clientOrderId: "buy-1",
    brokerOrderId: "broker-1",
  }
  const ownershipLookupCause = new Error("ownership lookup unavailable")
  const states = [
    {},
    { registry: {} },
    {
      registry: {
        getOwnership: () => { throw ownershipLookupCause },
      },
    },
  ]
  for (const state of states) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
      operation: "cancel",
      order,
      reason: "PROCESS_SHUTDOWN",
      reasonSuffix: "NOT_DURABLE",
      explanation: "REASON: cancellation intent was not durable.",
      state,
    })
    assert.equal(error.reasonCode, "SHUTDOWN_NOT_DURABLE")
    assert.equal(error.context.symbol, "ADAUSDT")
    assert.equal(Object.hasOwn(error.context, "strategyId"), false)
    if (state.registry?.getOwnership) {
      assert.equal(error.context.ownershipLookupStatus, "LOOKUP_FAILED")
    }
  }
})

test("uses the canonical cancellation-failure event for fill reconciliation diagnostics", () => {
  const error = createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_IDENTITY_MISMATCH,
    operation: "validate-owned-buy-fill-identity",
    order: {
      market: { symbol: "ADAUSDT" },
      side: "BUY",
      clientOrderId: "buy-1",
      brokerOrderId: "broker-1",
    },
    reasonCode: "SHUTDOWN_BUY_FILL_IDENTITY_MISMATCH",
    explanation: "REASON: The fill belongs to a different order.",
  })

  assert.equal(error.context.eventName, HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED)
  assert.equal(error.code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BUY_FILL_IDENTITY_MISMATCH)
  assert.equal(error.reasonCode, "SHUTDOWN_BUY_FILL_IDENTITY_MISMATCH")
})
