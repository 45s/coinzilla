import assert from "node:assert/strict"
import { test } from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"

import {
  applyOwnedOrderSnapshots,
  reconcileOwnedOrderFills,
  reconcileOwnedOrdersTransition,
} from "./reconcile-owned-orders.js"


const baseAsset = new Asset({
  id: "ada",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const pendingMarket = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})

function createAcknowledgedPendingOrder({ clientOrderId = "pending-sell-1" } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId: "broker-pending-sell-1",
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "harvester-testnet",
    market: pendingMarket,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 2,
  })
}

function createPendingOwnedOrderContext({ lookupResult } = {}) {
  const pendingOrder = {
    clientOrderId: "pending-sell-1",
    brokerOrderId: undefined,
    market: pendingMarket,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "PENDING",
  }
  const acknowledgedOrder = createAcknowledgedPendingOrder()
  let registeredOrder = pendingOrder
  const registry = {
    orders: [registeredOrder],
    getOrder: ({ clientOrderId }) => registeredOrder.clientOrderId === clientOrderId ? registeredOrder : undefined,
    attachAcknowledgedBrokerOrderId: ({ order }) => {
      registeredOrder = order
      registry.orders = [order]
      return { registry }
    },
  }
  const pauses = []
  const context = {
    state: { registry },
    broker: {
      getCanonicalOrder: async () => lookupResult ?? ({
        ok: true,
        data: acknowledgedOrder,
      }),
    },
    runTransition: async ({ task }) => task(),
    collectOwnedOrderSnapshots: async () => ({
      symbols: [pendingMarket.symbol],
      snapshots: [],
    }),
    applyOwnedOrderSnapshotsTransition: async () => ({
      ok: true,
      data: { reconciled: 1 },
    }),
    pause: async (input) => pauses.push(input),
  }
  return {
    context,
    pendingOrder,
    acknowledgedOrder,
    pauses,
    getRegisteredOrder: () => registeredOrder,
  }
}

function makeOrder({ status = "OPEN", executedQuantity = "0" } = {}) {
  return {
    clientOrderId: "rs-sell-1",
    brokerOrderId: "broker-sell-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "SELL",
    type: "LIMIT",
    status,
    originalQuantity: { amount: "1" },
    executedQuantity: { amount: executedQuantity },
  }
}

function createReconciliationRegistry({ currentOrder }) {
  let registeredOrder = currentOrder
  const registry = {
    getOrder: () => registeredOrder,
    orders: [registeredOrder],
    applyUpdate({ order }) {
      registeredOrder = order
      this.orders = [order]
      return {
        registry: this,
        order,
      }
    },
  }
  return {
    registry,
    getRegisteredOrder: () => registeredOrder,
  }
}

function createReconciliationContext({
  currentOrder,
  historyOrder,
  fills,
  processedFillIds,
  calls,
  registry,
}) {
  return {
    state: {
      registry,
      processedFillIdsByOrder: new Map([
        [currentOrder.brokerOrderId, new Set(processedFillIds)],
      ]),
    },
    collectOwnedOrderSnapshots: async ({ ownedOrders }) => {
      calls.push({
        type: "collect",
        clientOrderIds: ownedOrders.map((order) => order.clientOrderId),
      })
      return {
        symbols: [currentOrder.market.symbol],
        snapshots: [{
          ownedOrder: currentOrder,
          historyOrder,
          fillIds: new Set(fills.map((fill) => fill.id)),
          fills,
        }],
      }
    },
    processExecutionFillTransition: async ({ order, fill }) => {
      calls.push({
        type: "fill",
        order,
        fill,
      })
      return {
        ok: true,
        data: {},
      }
    },
    processUserDataEventTransition: async () => ({
      ok: true,
      data: {},
    }),
    pause: async ({ symbol, reason, error }) => {
      calls.push({
        type: "pause",
        symbol,
        reason,
        error,
      })
    },
  }
}

function makeReconciliationFixture({
  currentOrder = makeOrder(),
  historyOrder = makeOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.4",
  }),
  fills = [{
    id: "fill-1",
    quantity: { amount: "0.4" },
  }],
  processedFillIds = [],
} = {}) {
  const calls = []
  const registryFixture = createReconciliationRegistry({ currentOrder })
  const context = createReconciliationContext({
    currentOrder,
    historyOrder,
    fills,
    processedFillIds,
    calls,
    registry: registryFixture.registry,
  })
  return {
    context,
    calls,
    registry: registryFixture.registry,
    getRegisteredOrder: registryFixture.getRegisteredOrder,
  }
}

test("scopes REST registry parity to the exact strategy-owned order set", async () => {
  const fixture = makeReconciliationFixture({
    fills: [],
    historyOrder: makeOrder(),
  })
  const targetOrder = fixture.getRegisteredOrder()
  fixture.registry.orders.push({
    ...makeOrder(),
    clientOrderId: "unrelated-strategy-sell",
    brokerOrderId: "broker-unrelated-strategy-sell",
  })
  const snapshot = {
    ownedOrder: targetOrder,
    historyOrder: makeOrder(),
    fillIds: new Set(),
    fills: [],
  }
  const reconciliation = {
    context: fixture.context,
    snapshots: [snapshot],
    symbols: ["ADAUSDT"],
    requestedSymbols: new Set(["ADAUSDT"]),
    recoveryMode: true,
  }

  const unscoped = await applyOwnedOrderSnapshots(reconciliation)
  assert.equal(unscoped.ok, false, "Unscoped parity must detect an unrelated registry order omitted from the target snapshot.")
  assert.equal(unscoped.failure.stage, "REST_STREAM_REGISTRY_RACE", "The baseline must expose the false-positive registry race.")

  const scoped = await applyOwnedOrderSnapshots({
    ...reconciliation,
    requestedClientOrderIds: new Set([targetOrder.clientOrderId]),
  })
  assert.equal(scoped.ok, true, "Strategy-scoped reconciliation must ignore unrelated strategy orders in the same market.")
  assert.equal(scoped.data.reconciled, 1, "Only the requested owned order must be reconciled.")
})

test("reconciles all active-order fills before accepting canonical open SELL coverage", async () => {
  const fixture = makeReconciliationFixture()
  const result = await reconcileOwnedOrderFills({
    context: fixture.context,
    order: fixture.getRegisteredOrder(),
  })

  assert.equal(result.ok, true, "Active canonical order history must reconcile successfully before the SELL is accepted as coverage.")
  assert.equal(result.data.order.status, "PARTIALLY_FILLED", "The registry must reflect the canonical active order status after reconciliation.")
  assert.equal(result.data.order.executedQuantity.amount, "0.4", "The canonical cumulative execution quantity must be applied to the registered order.")
  assert.equal(fixture.calls.filter((call) => call.type === "fill").length, 1, "Every missing canonical fill must be applied exactly once.")
  assert.equal(fixture.getRegisteredOrder(), result.data.order, "The returned reconciled order must be the order committed to the registry.")
})

test("returns terminal canonical history for the terminal-fill reconciliation boundary", async () => {
  const fixture = makeReconciliationFixture({
    historyOrder: makeOrder({
      status: "CANCELED",
      executedQuantity: "0.4",
    }),
  })
  const result = await reconcileOwnedOrderFills({
    context: fixture.context,
    order: fixture.getRegisteredOrder(),
  })

  assert.equal(result.ok, true, "A terminal canonical order must be handed to the terminal reconciliation boundary.")
  assert.equal(result.data.terminal, true, "Terminal history must be explicitly marked so callers cannot preserve it as active coverage.")
  assert.equal(result.data.order.status, "CANCELED", "The terminal boundary must receive the canonical canceled status.")
  assert.equal(fixture.calls.some((call) => call.type === "fill"), false, "Terminal fills must be applied by the dedicated terminal reconciliation workflow, not twice here.")
})

test("fails closed when canonical history is behind registered cumulative execution", async () => {
  const fixture = makeReconciliationFixture({
    currentOrder: makeOrder({
      status: "PARTIALLY_FILLED",
      executedQuantity: "0.5",
    }),
    historyOrder: makeOrder({
      status: "PARTIALLY_FILLED",
      executedQuantity: "0.4",
    }),
  })
  const result = await reconcileOwnedOrderFills({
    context: fixture.context,
    order: fixture.getRegisteredOrder(),
  })

  assert.equal(result.ok, false, "History behind the registered cumulative execution must fail closed.")
  assert.equal(result.failure.stage, "REST_STREAM_EXECUTION_LAG", "Execution lag must retain its stable reconciliation failure stage.")
  assert.equal(fixture.calls.some((call) => call.type === "pause"), true, "A canonical execution lag must pause the affected market before returning failure.")
})


test("fails closed when a registered order is omitted from the canonical snapshot set", async () => {
  const currentOrder = makeOrder()
  const pauses = []
  const context = {
    state: {
      registry: {
        orders: [currentOrder],
      },
    },
    pause: async (input) => pauses.push(input),
  }

  const result = await applyOwnedOrderSnapshots({
    context,
    snapshots: [],
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "A missing canonical order snapshot must fail reconciliation.")
  assert.equal(result.failure.stage, "REST_STREAM_REGISTRY_RACE",
    "A registry/snapshot identity mismatch must retain its stable failure stage.")
  assert.equal(pauses.length, 1, "The affected market must pause when the snapshot set omits an active registered order.")
  assert.equal(pauses[0].symbol, "ADAUSDT", "The pause must be scoped to the registered order's market.")
})

test("returns an empty reconciliation result when no owned orders are in scope", async () => {
  const context = {
    state: {
      registry: {
        orders: [],
      },
    },
    runTransition: async ({ task }) => task(),
  }

  const result = await reconcileOwnedOrdersTransition({
    context,
    options: {
      symbol: "ADAUSDT",
    },
  })

  assert.equal(result.ok, true, "An empty scoped registry is a valid reconciliation state.")
  assert.equal(result.data.reconciled, 0, "No owned orders must produce a zero reconciliation count.")
  assert.deepEqual(result.data.symbols, [], "An empty scope must not invent market symbols.")
})


test("attaches a canonical broker identity to a pending owned order before snapshot reconciliation", async () => {
  const fixture = createPendingOwnedOrderContext()
  let lookupCalls = 0
  fixture.context.broker.getCanonicalOrder = async () => {
    lookupCalls += 1
    return {
      ok: true,
      data: fixture.acknowledgedOrder,
    }
  }

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, true, "A pending owned order must reconcile through its canonical client-order identity.")
  assert.equal(lookupCalls, 1, "The pending order must be resolved exactly once by clientOrderId.")
  assert.equal(fixture.getRegisteredOrder(), fixture.acknowledgedOrder,
    "The acknowledged canonical order must be attached to the shared registry.")
  assert.equal(result.data.reconciled, 1, "Snapshot reconciliation must continue after pending-order attachment.")
})

test("pauses when a pending owned order lookup returns a different canonical identity", async () => {
  const fixture = createPendingOwnedOrderContext()
  const mismatchedOrder = createAcknowledgedPendingOrder({
    clientOrderId: "different-client-order",
  })
  fixture.context.broker.getCanonicalOrder = async () => ({
    ok: true,
    data: mismatchedOrder,
  })

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, false, "A mismatched canonical order identity must fail pending-order reconciliation.")
  assert.equal(result.failure.stage, "PENDING_ORDER_LOOKUP_IDENTITY",
    "The identity mismatch must retain its stable reconciliation stage.")
  assert.equal(fixture.pauses.length, 1, "The affected market must pause on a pending-order identity mismatch.")
})

test("rejects a successful-shaped pending lookup without a canonical order", async () => {
  const fixture = createPendingOwnedOrderContext()
  fixture.context.broker.getCanonicalOrder = async () => ({
    ok: true,
    data: {
      clientOrderId: fixture.pendingOrder.clientOrderId,
      brokerOrderId: "broker-pending-sell-1",
    },
  })

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, false,
    "A successful lookup must still return a canonical order before pending ownership can be promoted.")
  assert.equal(result.failure.stage, "PENDING_ORDER_LOOKUP_SHAPE",
    "A malformed canonical lookup result must retain its stable failure stage.")
  assert.equal(fixture.pauses.length, 1,
    "The market must remain paused when a pending order cannot be resolved to canonical facts.")
})

test("accepts an acknowledgement already attached while pending-order lookup was in flight", async () => {
  const fixture = createPendingOwnedOrderContext()
  const { acknowledgedOrder } = fixture
  let attachmentCalls = 0
  fixture.context.state.registry.getOrder = () => {
    fixture.context.state.registry.orders = [acknowledgedOrder]
    return acknowledgedOrder
  }
  fixture.context.state.registry.attachAcknowledgedBrokerOrderId = () => {
    attachmentCalls += 1
    throw new Error("an already attached broker identity must not be attached twice")
  }

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, true,
    "A matching broker identity attached by a racing acknowledgement must be accepted without a second attachment.")
  assert.equal(attachmentCalls, 0,
    "The registry must not attach the same acknowledged broker identity more than once.")
  assert.equal(fixture.context.state.registry.orders[0], acknowledgedOrder,
    "The post-acknowledgement registry order must remain the canonical order after reconciliation.")
})

test("fails closed when the pending order disappears before broker identity attachment", async () => {
  const fixture = createPendingOwnedOrderContext()
  fixture.context.state.registry.getOrder = () => undefined

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, false,
    "The broker identity must not be attached after the original pending registry order disappears.")
  assert.equal(result.failure.stage, "PENDING_ORDER_ATTACHMENT",
    "A disappeared pending order must retain its stable ownership failure stage.")
  assert.equal(fixture.pauses.length, 1,
    "The affected market must pause when pending-order registry identity is lost.")
})

test("pauses when pending-order canonical lookup throws before broker acknowledgement is resolved", async () => {
  const fixture = createPendingOwnedOrderContext()
  fixture.context.broker.getCanonicalOrder = async () => {
    throw new Error("canonical pending-order lookup timed out")
  }

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, false,
    "A thrown canonical pending-order lookup must not allow an unresolved SELL to be evaluated.")
  assert.equal(result.failure.stage, "PENDING_ORDER_LOOKUP_EXCEPTION",
    "A thrown pending-order lookup must retain its stable reconciliation stage.")
  assert.equal(fixture.pauses.length, 1,
    "The affected market must pause while the original pending SELL outcome remains unknown.")
})

test("pauses when pending-order canonical lookup explicitly reports failure", async () => {
  const fixture = createPendingOwnedOrderContext()
  const lookupError = new Error("canonical pending-order lookup unavailable")
  fixture.context.broker.getCanonicalOrder = async () => ({
    ok: false,
    errors: [lookupError],
  })

  const result = await reconcileOwnedOrdersTransition({
    context: fixture.context,
    options: { symbol: pendingMarket.symbol },
  })

  assert.equal(result.ok, false,
    "An unsuccessful canonical lookup must not release the pending SELL reconciliation barrier.")
  assert.equal(result.failure.stage, "PENDING_ORDER_LOOKUP",
    "An unsuccessful pending-order lookup must retain its stable reconciliation stage.")
  assert.equal(result.errors[0], lookupError,
    "The broker lookup failure must be preserved as the reconciliation cause.")
})

test("returns the initial serialized transition failure without collecting snapshots", async () => {
  const failure = {
    ok: false,
    errors: [new Error("initial registry transition failed")],
  }
  const context = {
    state: { registry: { orders: [] } },
    runTransition: async () => failure,
    collectOwnedOrderSnapshots: async () => {
      throw new Error("snapshot collection must not run")
    },
  }

  const result = await reconcileOwnedOrdersTransition({
    context,
    options: {},
  })

  assert.equal(result, failure, "The initial serialized transition failure must be returned unchanged.")
})

test("returns the second serialized transition failure after pending-order reconciliation", async () => {
  const failure = {
    ok: false,
    errors: [new Error("post-attachment registry transition failed")],
  }
  let transitionCalls = 0
  const context = {
    state: { registry: { orders: [] } },
    runTransition: async ({ task }) => {
      transitionCalls += 1
      return transitionCalls === 2 ? failure : task()
    },
  }

  const result = await reconcileOwnedOrdersTransition({
    context,
    options: {},
  })

  assert.equal(result, failure, "The second serialized transition failure must be returned unchanged.")
  assert.equal(transitionCalls, 2, "Both serialized registry snapshots must be requested before returning the second failure.")
})


test("active-only owner reconciliation excludes historical terminal orders", async () => {
  const terminalOrder = makeOrder({
    status: "CANCELED",
  })
  terminalOrder.clientOrderId = "historical-terminal"
  const activeOrder = makeOrder({
    status: "OPEN",
  })
  activeOrder.clientOrderId = "active-order"
  const orders = [terminalOrder, activeOrder]
  const collectedClientOrderIds = []
  const context = {
    state: {
      registry: {
        orders,
        getOwnership: () => ({
          strategyId: "legacy-position-reducer",
        }),
      },
    },
    runTransition: ({ task }) => task(),
    collectOwnedOrderSnapshots: async ({ ownedOrders }) => {
      collectedClientOrderIds.push(...ownedOrders.map((order) => order.clientOrderId))
      return {
        symbols: ["ADAUSDT"],
        snapshots: [],
      }
    },
    applyOwnedOrderSnapshotsTransition: async () => ({
      ok: true,
      data: {
        reconciled: 0,
      },
    }),
    pause: async () => {},
  }

  const result = await reconcileOwnedOrdersTransition({
    context,
    options: {
      strategyId: "legacy-position-reducer",
      activeOnly: true,
    },
  })

  assert.equal(result.ok, true)
  assert.deepEqual(collectedClientOrderIds, ["active-order"])
})
