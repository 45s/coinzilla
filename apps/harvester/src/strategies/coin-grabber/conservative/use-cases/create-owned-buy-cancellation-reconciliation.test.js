import assert from "node:assert/strict"
import test from "node:test"
import {
  createBuyCancellationFailure,
  publishOwnedBuyCancellationResult,
  validateOwnedBuyCancellationResponse,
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

test("records a typed FILLED-during-cancellation decision and completes after fill reconciliation", () => {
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

  assert.equal(result.ok, true, "A broker-confirmed FILLED state completes cancellation reconciliation without claiming the order was cancelled.")
  assert.equal(result.data.canceled, 0, "A FILLED order must not be counted as cancelled.")
  assert.equal(result.data.reconciled, 1, "The confirmed fill must be retained in the reconciliation result.")
  assert.equal(result.decisionError.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE", "The terminal-state decision must expose its stable typed code.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INTERRUPTED_BY_FILLED", "The result must expose the exact shutdown decision reason.")
  assert.match(result.explanation, /^REASON: /, "The result must explain why the order was not counted as cancelled.")
  assert.equal(publishedFailure.error, result.decisionError, "The lifecycle failure event must carry the same typed decision diagnostic.")
})

test("wraps generic broker cancellation failures with typed order context and a stable reason", async () => {
  const cause = new Error("broker did not confirm cancellation")
  let pausedFailure
  const order = {
    market: { symbol: "ADAUSDT" },
    side: "BUY",
    clientOrderId: "shutdown-buy-3",
    brokerOrderId: "broker-buy-3",
  }
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      markCancellationFailure: async (input) => {
        pausedFailure = input
        return { ok: false,
errors: [input.error] }
      },
      markCancellationUnknown: async (input) => {
        pausedFailure = input
        return { ok: false,
errors: [input.error] }
      },
    },
    order,
    result: { ok: false,
errors: [cause] },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "An unconfirmed broker response must remain a failure.")
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "Generic broker failures must be converted to the strategy-owned custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_OUTCOME_UNCONFIRMED", "The failure must expose a stable broker cancellation code.")
  assert.equal(result.errors[0].cause, cause, "The original broker failure must remain the native cause.")
  assert.equal(result.errors[0].context.symbol, "ADAUSDT", "The error must identify the affected market.")
  assert.equal(result.errors[0].context.clientOrderId, order.clientOrderId, "The error must identify the owned order.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNCONFIRMED", "The failure must expose the exact shutdown decision reason.")
  assert.match(result.explanation, /^REASON: /, "The failure must explain why cancellation was not confirmed.")
  assert.equal(pausedFailure.error, result.errors[0], "The safety handler must receive the same typed error returned by the workflow.")
})

test("classifies a confirmed NOT_SENT broker cancellation with its own code and reason", async () => {
  const cause = new Error("broker rejected cancellation before sending")
  const order = {
    market: { symbol: "ADAUSDT" },
    side: "BUY",
    clientOrderId: "shutdown-buy-not-sent",
    brokerOrderId: "broker-buy-not-sent",
  }
  let failure
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      markCancellationFailure: async (input) => {
        failure = input
        return { ok: false,
errors: [input.error] }
      },
    },
    order,
    result: {
      ok: false,
      cancellationOutcome: "NOT_SENT",
      errors: [cause],
    },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A confirmed NOT_SENT cancellation must remain a failed cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_NOT_SENT", "The known NOT_SENT outcome must not be mislabeled as unknown.")
  assert.equal(result.errors[0].cause, cause, "The original broker rejection must remain the native cause.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_NOT_SENT", "The workflow must expose the exact shutdown decision reason.")
  assert.match(result.explanation, /broker confirmed that BUY cancellation .* was not sent/i, "The explanation must state that no broker cancellation request was sent.")
  assert.equal(failure.error, result.errors[0], "The safety handler must receive the same typed NOT_SENT error.")
})

