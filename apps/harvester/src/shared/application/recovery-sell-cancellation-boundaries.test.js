import assert from "node:assert/strict"
import test from "node:test"
import {
  RecoverySellCancellationError,
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import {
     Asset,
    CanonicalOrder,
    Market,
    Money,
    Quantity 
  } from "@coinzilla/entities"
import {
  canReconcileUnknownRecoverySell,
  fetchCanonicalRecoverySellOrder,
  isMatchingCanonicalRecoverySellOrder,
  reconcileUnknownRecoverySellOrder,
} from "./recovery-sell-canonical-order.js"
import { resolveRecoverySellCancellationOrder } from "./recovery-sell-stale-order-reconciliation.js"
import { applyRecoverySellCancellation } from "./recovery-sell-cancellation-application.js"

function createOrder({
     status = "OPEN",
    clientOrderId = "client-1",
    brokerOrderId = "broker-1",
    side = "SELL" 
  } = {}) {
  const baseAsset = new Asset({
     id: "asset:ADA",
    code: "ADA" 
  })
  const quoteAsset = new Asset({
     id: "asset:USDT",
    code: "USDT" 
  })
  const market = new Market({
     venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset 
  })
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({
     amount: "1",
    asset: quoteAsset 
  }),
    originalQuantity: new Quantity({
     amount: "10",
    asset: baseAsset 
  }),
    executedQuantity: new Quantity({
     amount: status === "FILLED" ? "10" : "0",
    asset: baseAsset 
  }),
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
  })
}

function createContext({
     order = createOrder(),
    registeredOrder = order,
    update = {} 
  } = {}) {
  const calls = []
  const registry = {
    getOrder: () => registeredOrder,
    getOwnership: () => ({
     strategyId: "legacy-position-reducer" 
  }),
    attachAcknowledgedBrokerOrderId: () => ({
     registry,
    applied: true 
  }),
    applyUpdate: () => ({
     registry,
    unknown: false,
    stale: false,
    ...update 
  }),
  }
  const context = {
    state: { registry },
    broker: {
     getCanonicalOrder: async () => ({
     ok: true,
    data: order 
  }) 
  },
    reconcileOwnedOrderFills: async () => ({
     ok: true 
  }),
    reconcileTerminalOrderFills: async () => ({
     ok: true 
  }),
    publishOrderCancelFailed: (event) => calls.push(["failed", event]),
    publishOrderCancelled: (event) => calls.push(["cancelled", event]),
    pause: async (event) => calls.push(["pause", event]),
  }
  return {
     context,
    registry,
    calls 
  }
}

test("matches only canonical SELL orders with the same client, broker and market identity", () => {
  const order = createOrder()
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: order,
    order 
  }), true)
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: createOrder({
     side: "BUY" 
  }),
    order 
  }), false)
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: createOrder({
     status: "UNKNOWN" 
  }),
    order 
  }), false)
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: createOrder({
     clientOrderId: "other" 
  }),
    order 
  }), false)
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: createOrder({
     brokerOrderId: "other" 
  }),
    order 
  }), false)
  assert.equal(isMatchingCanonicalRecoverySellOrder({
     canonicalOrder: null,
    order 
  }), false)
})

test("allows UNKNOWN reconciliation only for matching strategy ownership and available capabilities", () => {
  const order = createOrder()
  const { context } = createContext({ order })
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order,
    strategyId: "legacy-position-reducer" 
  }), true)
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order,
    strategyId: "coin-grabber" 
  }), false)
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order,
    allowUnknownOrderReconciliation: () => true 
  }), true)
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order,
    allowUnknownOrderReconciliation: () => false 
  }), false)
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order: {},
    strategyId: undefined 
  }), false)
  context.broker = {}
  assert.equal(canReconcileUnknownRecoverySell({
     context,
    order,
    strategyId: "legacy-position-reducer" 
  }), false)
})

test("looks up canonical order by broker identity first and falls back to client correlation", async () => {
  const order = createOrder()
  const { context } = createContext({ order })
  const identifiers = []
  context.broker.getCanonicalOrder = async (input) => {
    identifiers.push(input)
    return {
     ok: true,
    data: order 
  }
  }
  await fetchCanonicalRecoverySellOrder({
     context,
    order,
    symbol: "ADAUSDT" 
  })
  assert.deepEqual(identifiers[0], {
     symbol: "ADAUSDT",
    orderId: "broker-1" 
  })
  const pending = {
    clientOrderId: order.clientOrderId,
    brokerOrderId: undefined,
    market: order.market,
    side: order.side,
    status: "UNKNOWN",
  }
  await fetchCanonicalRecoverySellOrder({
     context,
    order: pending,
    symbol: "ADAUSDT" 
  })
  assert.deepEqual(identifiers[1], {
     symbol: "ADAUSDT",
    clientOrderId: "client-1" 
  })
})

test("returns an explicit failed lookup when broker lookup is unavailable or throws", async () => {
  const order = createOrder()
  const { context } = createContext({ order })
  context.broker = {}
  assert.equal((await fetchCanonicalRecoverySellOrder({
     context,
    order,
    symbol: "ADAUSDT" 
  })).ok, false)
  const providerFailure = new Error("provider unavailable")
  context.broker.getCanonicalOrder = async () => { throw providerFailure }
  const failed = await fetchCanonicalRecoverySellOrder({
    context,
    order,
    symbol: "ADAUSDT",
  })
  assert.equal(failed.ok, false)
  assert.ok(failed.errors[0] instanceof RecoverySellCancellationError,
    "Thrown broker lookup failures must use the Recovery SELL error contract.")
  assert.equal(failed.errors[0].code, RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UNAVAILABLE,
    "Thrown broker lookup failures must expose a stable failure code.")
  assert.equal(failed.errors[0].cause, providerFailure,
    "The typed lookup failure must preserve its original provider cause.")
})

test("reconciles an UNKNOWN order from authoritative canonical broker state", async () => {
  const canonicalOrder = createOrder()
  const unknownOrder = {
    clientOrderId: canonicalOrder.clientOrderId,
    brokerOrderId: undefined,
    market: canonicalOrder.market,
    side: canonicalOrder.side,
    status: "UNKNOWN",
  }
  const {
     context,
    registry 
  } = createContext({
     order: canonicalOrder,
    registeredOrder: unknownOrder 
  })
  const result = await reconcileUnknownRecoverySellOrder({
     context,
    order: unknownOrder,
    symbol: "ADAUSDT" 
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.order, canonicalOrder)
  assert.equal(context.state.registry, registry)
})

test("fails closed when canonical UNKNOWN reconciliation cannot prove matching identity", async () => {
  const order = createOrder()
  const {
     context,
    calls 
  } = createContext({ order })
  context.broker.getCanonicalOrder = async () => ({
     ok: true,
    data: createOrder({
     clientOrderId: "different" 
  }) 
  })
  const result = await reconcileUnknownRecoverySellOrder({
     context,
    order,
    symbol: "ADAUSDT" 
  })
  assert.equal(result.ok, false)
  assert.equal(calls.some(([kind]) => kind === "failed"), true)
  assert.equal(calls.some(([kind]) => kind === "pause"), true)
})

test("accepts an acknowledged cancellation only after terminal fill reconciliation", async () => {
  const canceledOrder = createOrder({
     status: "CANCELED" 
  })
  const {
     context,
    calls 
  } = createContext({
     order: canceledOrder 
  })
  const result = await applyRecoverySellCancellation({
    context,
    order: canceledOrder,
    canceledOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, true)
  assert.equal(context.state.reconciledTerminalOrderClientIds.has("client-1"), true)
  assert.equal(calls.some(([kind]) => kind === "cancelled"), true)
})

test("rejects an acknowledged cancellation that has not reached a terminal state", async () => {
  const openOrder = createOrder()
  const {
     context,
    calls 
  } = createContext({
     order: openOrder 
  })
  const result = await applyRecoverySellCancellation({
    context,
    order: openOrder,
    canceledOrder: openOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, false)
  assert.equal(calls.some(([kind]) => kind === "failed"), true)
  assert.equal(calls.some(([kind]) => kind === "pause"), true)
})

test("uses the latest registered terminal order when a cancellation response is stale", async () => {
  const canceledOrder = createOrder({
     status: "CANCELED" 
  })
  const { context } = createContext({
    order: canceledOrder,
    registeredOrder: canceledOrder,
    update: {
     stale: true 
  },
  })
  const result = await resolveRecoverySellCancellationOrder({
    context,
    order: canceledOrder,
    canceledOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.canceledOrder, canceledOrder)
})
