import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES } from "../domain/transition-error.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { createLegacyPositionReducerExecutionCallbacks } from "./order-callbacks.js"

const baseAsset = new Asset({
  id: "binance:ZRO",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "binance:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})
const ownership = {
  strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  positionId: "rs-position-1",
  purpose: "RECOVERY_BUY",
  cycleId: "rs-cycle-1",
}

function createOrder({ side = "BUY", status = "PENDING", brokerOrderId, clientOrderId = "rs-buy-1" } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    ...(brokerOrderId === undefined ? {} : { brokerOrderId }),
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status,
    createdAt: 100,
    ...(status === "PENDING" ? {} : {
      acknowledgedAt: 101,
      updatedAt: 102,
    }),
  })
}

function createFixture() {
  const state = { orderRegistry: OrderRegistry.empty() }
  return {
    state,
    callbacks: createLegacyPositionReducerExecutionCallbacks({ state }),
  }
}

test("registers pending LPR order ownership and preserves it through broker acknowledgement", () => {
  const { state, callbacks } = createFixture()
  const pendingOrder = createOrder()

  const pending = callbacks.onPendingOrder({
    order: pendingOrder,
    ownership,
  })
  assert.equal(pending.applied, true, "The first valid LPR pending order must be registered before broker submission.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }).status, "PENDING",
    "The registry must retain the pending state until a broker acknowledgement is received.")
  assert.deepEqual(state.orderRegistry.getOwnership({ clientOrderId: pendingOrder.clientOrderId }), {
    clientOrderId: pendingOrder.clientOrderId,
    ...ownership,
  }, "The pending order must be attributed to the exact LPR Position and cycle before submission.")

  const acknowledgement = callbacks.onAcknowledgedOrder({
    order: createOrder({
      status: "OPEN",
      brokerOrderId: "broker-rs-buy-1",
    }),
  })
  assert.equal(acknowledgement.ownership.positionId, ownership.positionId,
    "Broker acknowledgement must return the original LPR Position ownership.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }).status, "UNKNOWN",
    "Acknowledgement attaches canonical broker identity but remains unresolved until authoritative order state arrives.")
  assert.deepEqual(state.orderRegistry.getOwnership({ brokerOrderId: "broker-rs-buy-1" }), {
    clientOrderId: pendingOrder.clientOrderId,
    brokerOrderId: "broker-rs-buy-1",
    ...ownership,
  }, "The canonical broker order ID must inherit the same immutable LPR Position and cycle ownership.")
})

test("retains UNKNOWN submission outcomes and their ownership for reconciliation", () => {
  const { state, callbacks } = createFixture()
  const pendingOrder = createOrder()
  callbacks.onPendingOrder({
    order: pendingOrder,
    ownership,
  })

  const result = callbacks.onSubmissionFailure({
    order: pendingOrder,
    outcome: "UNKNOWN",
  })

  assert.equal(result.applied, true, "An ambiguous submission outcome must transition the pending order to UNKNOWN.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }).status, "UNKNOWN",
    "An uncertain LPR submission must remain registered and block duplicate submission until reconciliation.")
  assert.deepEqual(state.orderRegistry.getOwnership({ clientOrderId: pendingOrder.clientOrderId }), {
    clientOrderId: pendingOrder.clientOrderId,
    ...ownership,
  }, "Unknown-order reconciliation must retain the original LPR Position and cycle attribution.")
})

test("removes a rejected pending LPR order and its ownership without retaining a false active order", () => {
  const { state, callbacks } = createFixture()
  const pendingOrder = createOrder()
  callbacks.onPendingOrder({
    order: pendingOrder,
    ownership,
  })

  const result = callbacks.onSubmissionFailure({
    order: pendingOrder,
    outcome: "REJECTED",
  })

  assert.equal(result.removed, true, "A definitive broker rejection must remove the never-accepted pending order.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }), undefined,
    "A rejected order must not remain in the active canonical order registry.")
  assert.equal(state.orderRegistry.getOwnership({ clientOrderId: pendingOrder.clientOrderId }), undefined,
    "Ownership must be removed together with the definitively rejected pending order.")
})

test("distinguishes an unregistered deferral from a registered pending-order deferral", () => {
  const { state, callbacks } = createFixture()
  const pendingOrder = createOrder()
  const unregistered = callbacks.onSubmissionDeferred({
    order: pendingOrder,
    registered: false,
  })
  assert.equal(unregistered.removed, false, "A deferral before pending registration must not mutate the order registry.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }), undefined,
    "An unregistered deferred order must remain absent from canonical order state.")

  callbacks.onPendingOrder({
    order: pendingOrder,
    ownership,
  })
  const registered = callbacks.onSubmissionDeferred({
    order: pendingOrder,
    registered: true,
  })
  assert.equal(registered.removed, true, "A registered pending order must be removed when submission is deferred.")
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: pendingOrder.clientOrderId }), undefined,
    "A deferred registered order must not remain as a phantom pending order.")
  assert.equal(state.orderRegistry.getOwnership({ clientOrderId: pendingOrder.clientOrderId }), undefined,
    "Removing a deferred pending order must remove its ownership record atomically.")
})

test("rejects pending LPR orders without complete strategy and cycle ownership", () => {
  const { state, callbacks } = createFixture()
  const pendingOrder = createOrder()

  assert.throws(
    () => callbacks.onPendingOrder({
      order: pendingOrder,
      ownership: {
        ...ownership,
        cycleId: "",
      },
    }),
    /Legacy Position Reducer submission requires matching LPR strategy, Position, purpose and cycle ownership/,
    "A pending LPR order without a valid cycle identity must fail before entering the shared order registry.",
  )
  assert.equal(state.orderRegistry.orders.length, 0,
    "Invalid LPR ownership must leave the canonical order registry unchanged.")
})


test("releases the exact SELL reservation for a known pre-broker deferral", async () => {
  const state = { orderRegistry: OrderRegistry.empty() }
  const sellOwnership = {
    ...ownership,
    purpose: "RECOVERY_SELL",
  }
  const sellOrder = createOrder({
    side: "SELL",
    clientOrderId: "rs-sell-not-sent",
  })
  let releaseCalls = 0
  const callbacks = createLegacyPositionReducerExecutionCallbacks({
    state,
    rejectPendingSellSubmission: async ({ order, ownership: registeredOwnership }) => {
      releaseCalls += 1
      assert.equal(order.clientOrderId, sellOrder.clientOrderId)
      assert.equal(registeredOwnership.cycleId, sellOwnership.cycleId)
      const removal = state.orderRegistry.removePending({
        clientOrderId: order.clientOrderId,
      })
      state.orderRegistry = removal.registry
      return {
        ok: true,
        data: {
          ...removal,
          released: true,
        },
      }
    },
  })

  callbacks.onPendingOrder({
    order: sellOrder,
    ownership: sellOwnership,
  })
  const result = await callbacks.onSubmissionFailure({
    order: sellOrder,
    outcome: "REJECTED",
    errors: [{
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_BEFORE_BROKER,
      outcomeUnknown: false,
    }],
  })

  assert.equal(releaseCalls, 1)
  assert.equal(result.removed, true)
  assert.equal(result.released, true)
  assert.equal(state.orderRegistry.getOrder({ clientOrderId: sellOrder.clientOrderId }), undefined)
  assert.equal(state.orderRegistry.getOwnership({ clientOrderId: sellOrder.clientOrderId }), undefined)
})
