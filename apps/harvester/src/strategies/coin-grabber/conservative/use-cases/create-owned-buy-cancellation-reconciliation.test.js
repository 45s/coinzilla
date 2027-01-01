import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import {
  applyOwnedBuyCancellationToRegistry,
  createBuyCancellationFailure,
  getActiveBuyOrdersToCancel,
  getUnknownOwnedBuyOrders,
  invokeOwnedBuyCancellation,
  prepareOwnedBuyCancellation,
  publishOwnedBuyCancellationResult,
  reconcileOwnedBuyCancellationFills,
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



const baseAsset = new Asset({ id: "ada",
code: "ADA" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "ADAUSDT",
baseAsset,
quoteAsset })

function createCanonicalBuyOrder({ status = "OPEN", clientOrderId = "buy-1", brokerOrderId = "broker-1", executed = "0" } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
asset: quoteAsset }),
    originalQuantity: new Quantity({ amount: "1",
asset: baseAsset }),
    executedQuantity: new Quantity({ amount: executed,
asset: baseAsset }),
    status,
    createdAt: 1,
  })
}

function createCanonicalBuyFill({ tradeId = "trade-1", clientOrderId = "buy-1", brokerOrderId = "broker-1", quantity = "0.1", executedAt = 1 } = {}) {
  return new Fill({
    tradeId,
    clientOrderId,
    brokerOrderId,
    market,
    side: "BUY",
    price: new Money({ amount: "1",
asset: quoteAsset }),
    quantity: new Quantity({ amount: quantity,
asset: baseAsset }),
    quoteQuantity: new Money({ amount: quantity,
asset: quoteAsset }),
    executedAt,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

test("filters unknown and active owned BUY orders by optional market and strategy identity", () => {
  const ownedOpen = createCanonicalBuyOrder({ status: "OPEN" })
  const ownedUnknown = createCanonicalBuyOrder({ status: "UNKNOWN",
clientOrderId: "buy-unknown" })
  const otherStrategy = createCanonicalBuyOrder({ status: "UNKNOWN",
clientOrderId: "other" })
  const state = {
    registry: {
      orders: [ownedOpen, ownedUnknown, otherStrategy],
      getOwnership: ({ clientOrderId }) => ({
        strategyId: clientOrderId === "other" ? "legacy-position-reducer" : "coin-grabber",
      }),
      getActiveOrders: () => [ownedOpen, otherStrategy],
    },
  }

  assert.deepEqual(getUnknownOwnedBuyOrders({
    state,
    symbol: "ADAUSDT",
    strategyId: "coin-grabber",
  }), [ownedUnknown])
  assert.deepEqual(getUnknownOwnedBuyOrders({ state }), [ownedUnknown, otherStrategy])
  assert.deepEqual(getActiveBuyOrdersToCancel({
    state,
    onlySymbol: "ADAUSDT",
    strategyId: "coin-grabber",
  }), [ownedOpen])
  const conservativeState = {
    registry: {
      getActiveOrders: () => [ownedOpen, otherStrategy],
      getOwnership: ({ clientOrderId }) => ({
        strategyId: clientOrderId === "other" ? "legacy-position-reducer" : "CG_coinGrabber",
      }),
    },
  }
  assert.deepEqual(getActiveBuyOrdersToCancel({ state: conservativeState }), [ownedOpen])
})

test("blocks cancellation when eligibility is not proven", async () => {
  const order = createCanonicalBuyOrder()
  const eligibilityError = new Error("market is unsafe")
  const result = await prepareOwnedBuyCancellation({
    context: {
      ensureCancellationEligible: async () => ({ ok: false,
errors: [eligibilityError] }),
      publishDurableIntent: async () => { throw new Error("must not publish") },
      pause: async () => undefined,
    },
    order,
    reason: "PROCESS_SHUTDOWN",
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INELIGIBLE")
  assert.equal(result.errors[0], eligibilityError)
})

test("pauses with a typed reason when the cancellation intent is not durable", async () => {
  const order = createCanonicalBuyOrder()
  const intentError = new Error("Journal not durable")
  let pauseInput
  const result = await prepareOwnedBuyCancellation({
    context: {
      ensureCancellationEligible: async () => ({ ok: true }),
      publishDurableIntent: async () => ({ ok: false,
errors: [intentError] }),
      pause: async (input) => { pauseInput = input },
    },
    order,
    reason: "PROCESS_SHUTDOWN",
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE")
  assert.equal(pauseInput.reasonCode, result.reasonCode)
  assert.equal(pauseInput.error, result.errors[0])
})

test("allows broker cancellation only after durable intent acceptance", async () => {
  const result = await prepareOwnedBuyCancellation({
    context: {
      ensureCancellationEligible: async () => ({ ok: true }),
      publishDurableIntent: async () => ({ ok: true }),
    },
    order: createCanonicalBuyOrder(),
    reason: "PROCESS_SHUTDOWN",
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result, undefined)
})

test("marks a thrown broker cancellation as unknown", async () => {
  const order = createCanonicalBuyOrder()
  const cause = new Error("broker transport lost")
  let unknownInput
  const result = await invokeOwnedBuyCancellation({
    context: {
      cancelOrderWithOperationalState: async () => { throw cause },
      markCancellationUnknown: async (input) => {
        unknownInput = input
        return { ok: false,
errors: [input.error] }
      },
    },
    order,
    reason: "PROCESS_SHUTDOWN",
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })
  assert.equal(unknownInput.error, cause)
  assert.equal(unknownInput.pauseOnFailure, true)
  assert.equal(result.ok, false)
})

test("rejects mismatched and non-terminal cancellation responses", async () => {
  const order = createCanonicalBuyOrder()
  const markUnknown = async (input) => ({ ok: false,
errors: [input.error] })
  const mismatch = await validateOwnedBuyCancellationResponse({
    context: { markCancellationUnknown: markUnknown,
markCancellationFailure: markUnknown },
    order,
    result: { ok: true,
data: createCanonicalBuyOrder({ status: "CANCELED",
clientOrderId: "different" }) },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reasonCode, "SHUTDOWN_BUY_CANCELLATION_IDENTITY_MISMATCH")

  const openResponse = await validateOwnedBuyCancellationResponse({
    context: { markCancellationUnknown: markUnknown,
markCancellationFailure: markUnknown },
    order,
    result: { ok: true,
data: createCanonicalBuyOrder({ status: "OPEN" }) },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(openResponse.ok, false)
  assert.equal(openResponse.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNCONFIRMED")
})

test("accepts a terminal canonical cancellation response with exact owned identity", async () => {
  const order = createCanonicalBuyOrder()
  const canceled = createCanonicalBuyOrder({ status: "CANCELED" })
  const accepted = await validateOwnedBuyCancellationResponse({
    context: {},
    order,
    result: { ok: true,
data: canceled },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.data, canceled)
})

test("preserves a broker-confirmed FILLED state during cancellation reconciliation", async () => {
  const order = createCanonicalBuyOrder()
  const filled = createCanonicalBuyOrder({ status: "FILLED",
executed: "1" })
  const result = await applyOwnedBuyCancellationToRegistry({
    context: { state: { registry: { getOrder: () => filled } } },
    order,
    cancellation: createCanonicalBuyOrder({ status: "CANCELED" }),
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.data.reconciledOrder, filled)
})

test("fails closed when the broker cancellation is not registered or registry update throws", async () => {
  const order = createCanonicalBuyOrder()
  const canceled = createCanonicalBuyOrder({ status: "CANCELED" })
  const markUnknown = async (input) => ({ ok: false,
errors: [input.error] })
  const unknown = await applyOwnedBuyCancellationToRegistry({
    context: {
      state: { registry: { getOrder: () => order,
applyUpdate: () => ({ unknown: true }) } },
      markCancellationUnknown: async (input) => {
        assert.equal(input.reason, "SHUTDOWN_BUY_CANCELLATION_NOT_REGISTERED")
        return markUnknown(input)
      },
    },
    order,
    cancellation: canceled,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(unknown.ok, false)

  const thrown = await applyOwnedBuyCancellationToRegistry({
    context: {
      state: { registry: { getOrder: () => order,
applyUpdate: () => { throw new Error("registry transition failed") } } },
      markCancellationUnknown: markUnknown,
    },
    order,
    cancellation: canceled,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(thrown.ok, false)
})

test("fails closed when a stale cancellation leaves the owned order active", async () => {
  const order = createCanonicalBuyOrder()
  const stale = await applyOwnedBuyCancellationToRegistry({
    context: {
      state: {
        registry: {
          getOrder: () => order,
          applyUpdate: () => ({ stale: true,
registry: { getOrder: () => order } }),
        },
      },
      markCancellationUnknown: async (input) => ({ ok: false,
errors: [input.error] }),
    },
    order,
    cancellation: createCanonicalBuyOrder({ status: "OPEN" }),
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(stale.ok, false)
})

test("accepts an applied terminal cancellation registry update", async () => {
  const order = createCanonicalBuyOrder()
  const canceled = createCanonicalBuyOrder({ status: "CANCELED" })
  const updatedRegistry = { getOrder: () => canceled }
  const applied = await applyOwnedBuyCancellationToRegistry({
    context: {
      state: {
        registry: {
          getOrder: () => order,
          applyUpdate: () => ({ registry: updatedRegistry }),
        },
      },
    },
    order,
    cancellation: canceled,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(applied.ok, true)
  assert.equal(applied.data.reconciledOrder, canceled)
})

test("fails closed when BUY fill history cannot be read or belongs to another order", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({
    status: "CANCELED",
    executed: "0.1",
  })
  const retrievalError = new Error("fill history unavailable")
  let pauseCalls = 0
  const failedRead = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => { throw retrievalError } },
      pause: async () => { pauseCalls += 1 },
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })
  assert.equal(failedRead.ok, false)
  assert.equal(failedRead.errors[0].cause, retrievalError)
  assert.equal(failedRead.errors[0].code, "HARVESTER_CONSERVATIVE_BUY_FILL_HISTORY_RECONCILIATION_FAILED")
  assert.equal(pauseCalls, 1)

  const identityMismatch = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => ({ ok: true,
data: [createCanonicalBuyFill({ clientOrderId: "other" })] }) },
      pause: async () => undefined,
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(identityMismatch.ok, false)
  assert.equal(identityMismatch.reasonCode, "SHUTDOWN_BUY_FILL_IDENTITY_MISMATCH")
})

test("rejects fill totals that disagree with terminal executed quantity", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({ status: "CANCELED",
executed: "0.1" })
  const result = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => ({ ok: true,
data: [] }) },
      pause: async () => undefined,
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(result.pauseReason, "SHUTDOWN_BUY_EXECUTED_QUANTITY_MISMATCH")
})

test("returns failed execution accounting transitions without claiming fill reconciliation", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({ status: "CANCELED",
executed: "0.1" })
  const processingFailure = new Error("fill accounting failed")
  const result = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => ({ ok: true,
data: [createCanonicalBuyFill()] }) },
      state: { registry: { getOrder: () => order } },
      processExecutionFillTransition: async () => ({ ok: false,
errors: [processingFailure] }),
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, processingFailure)
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_BUY_FILL_ACCOUNTING_FAILED")
})

test("rejects malformed and conflicting duplicate BUY execution history facts", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({ status: "CANCELED",
executed: "0.1" })
  const invalidHistory = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => ({ ok: true,
data: [{ tradeId: "not-a-Fill" }] }) },
      pause: async () => undefined,
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(invalidHistory.ok, false)
  assert.match(invalidHistory.errors[0].message, /different order/)

  const duplicateHistory = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: {
        getFills: async () => ({
          ok: true,
          data: [
            createCanonicalBuyFill({ quantity: "0.05" }),
            createCanonicalBuyFill({ quantity: "0.04" }),
          ],
        }),
      },
      pause: async () => undefined,
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(duplicateHistory.ok, false)
  assert.match(duplicateHistory.errors[0].message, /conflicting duplicate/)
})

test("applies every reconciled BUY fill after the terminal order quantity is verified", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({ status: "CANCELED",
executed: "0.1" })
  const result = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => ({ ok: true,
data: [createCanonicalBuyFill()] }) },
      state: { registry: { getOrder: () => order } },
      processExecutionFillTransition: async () => ({ ok: true }),
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.reconciled, 1)
})

test("publishes confirmed cancellation and already-terminal non-FILLED outcomes without false cancellation counts", () => {
  let canceledOrder
  const context = {
    publishOrderCancelled: ({ order }) => { canceledOrder = order },
    publishOrderCancelFailed: () => undefined,
  }
  const canceled = createCanonicalBuyOrder({ status: "CANCELED" })
  const canceledResult = publishOwnedBuyCancellationResult({
    context,
    reconciledOrder: canceled,
    fills: { data: { reconciled: 0 } },
    reasonPrefix: "SHUTDOWN",
  })
  assert.equal(canceledResult.ok, true)
  assert.equal(canceledResult.data.canceled, 1)
  assert.equal(canceledOrder, canceled)

  const rejected = createCanonicalBuyOrder({ status: "REJECTED" })
  const rejectedResult = publishOwnedBuyCancellationResult({
    context,
    reconciledOrder: rejected,
    fills: { data: { reconciled: 0 } },
    reasonPrefix: "SHUTDOWN",
  })
  assert.equal(rejectedResult.ok, true)
  assert.equal(rejectedResult.data.canceled, 0)
  assert.match(rejectedResult.explanation, /terminal state REJECTED/)
  assert.equal(rejectedResult.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INTERRUPTED_BY_REJECTED")
})


test("rejects non-canonical broker cancellation payloads", async () => {
  const order = createCanonicalBuyOrder()
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      markCancellationFailure: async (input) => ({
        ok: false,
        errors: [input.error],
      }),
      markCancellationUnknown: async (input) => ({
        ok: false,
        errors: [input.error],
      }),
    },
    order,
    result: {
      ok: true,
      data: { status: "CANCELED" },
    },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNCONFIRMED")
})

test("returns a typed failure when cancellation reconciliation is still non-terminal", () => {
  const order = createCanonicalBuyOrder({ status: "OPEN" })
  const result = publishOwnedBuyCancellationResult({
    context: {
      publishOrderCancelled: () => { throw new Error("open order cannot be reported as cancelled") },
      publishOrderCancelFailed: () => undefined,
    },
    reconciledOrder: order,
    fills: { data: { reconciled: 0 } },
    reasonPrefix: "SHUTDOWN",
  })
  assert.equal(result.ok, false)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INTERRUPTED_BY_OPEN")
  assert.equal(result.pauseReason, result.reasonCode)
})

test("reconciles multiple BUY fills in deterministic execution-time order", async () => {
  const order = createCanonicalBuyOrder({ status: "PARTIALLY_FILLED",
executed: "0.1" })
  const cancellation = createCanonicalBuyOrder({ status: "CANCELED",
executed: "0.1" })
  const processedTradeIds = []
  const result = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: {
        getFills: async () => ({
          ok: true,
          data: [
            createCanonicalBuyFill({
              tradeId: "trade-2",
              quantity: "0.05",
              executedAt: 2,
            }),
            createCanonicalBuyFill({
              tradeId: "trade-1",
              quantity: "0.05",
              executedAt: 1,
            }),
          ],
        }),
      },
      state: { registry: { getOrder: () => order } },
      processExecutionFillTransition: async ({ fill }) => {
        processedTradeIds.push(fill.tradeId)
        return { ok: true }
      },
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: false,
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.reconciled, 2)
  assert.deepEqual(processedTradeIds, ["trade-1", "trade-2"])
})


test("preserves failure-state callback exceptions after an unknown broker cancellation", async () => {
  const order = createCanonicalBuyOrder()
  const callbackCause = new Error("cannot persist cancellation UNKNOWN state")
  const result = await validateOwnedBuyCancellationResponse({
    context: {
      markCancellationUnknown: async () => {
        throw callbackCause
      },
    },
    order,
    result: {
      ok: true,
      data: createCanonicalBuyOrder({
        status: "CANCELED",
        clientOrderId: "different-client-order",
      }),
    },
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_CANCELLATION_FAILURE_STATE_UPDATE_FAILED")
  assert.equal(result.errors[0].cause, callbackCause)
  assert.equal(result.errors[1].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_OUTCOME_UNCONFIRMED")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_FAILURE_STATE_UPDATE_FAILED")
  assert.match(result.explanation, /^REASON: /)
})

test("retains fill-history and safety-pause failures when both boundaries fail", async () => {
  const order = createCanonicalBuyOrder({
    status: "PARTIALLY_FILLED",
    executed: "0.1",
  })
  const cancellation = createCanonicalBuyOrder({
    status: "CANCELED",
    executed: "0.1",
  })
  const historyCause = new Error("broker fill history unavailable")
  const pauseCause = new Error("safety-pause persistence unavailable")
  const result = await reconcileOwnedBuyCancellationFills({
    context: {
      broker: { getFills: async () => { throw historyCause } },
      pause: async () => { throw pauseCause },
    },
    order,
    cancellation,
    reasonPrefix: "SHUTDOWN",
    pauseOnFailure: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 2, "Both the primary reconciliation failure and safety-pause failure must remain visible.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_BUY_FILL_HISTORY_RECONCILIATION_FAILED")
  assert.equal(result.errors[0].cause, historyCause)
  assert.equal(result.errors[1].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_FACT_NOT_DURABLE")
  assert.equal(result.errors[1].cause, pauseCause)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_FILL_RECONCILIATION_PAUSE_NOT_DURABLE")
  assert.match(result.explanation, /^REASON: /)
})
