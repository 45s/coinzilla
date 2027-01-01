import test from "node:test"
import assert from "node:assert/strict"
import {
  Asset,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { resolveAggressiveSellFillAllocations } from "../strategies/coin-grabber/aggressive/index.js"
import { handleLegacyPositionReducerOrderStatus } from "../strategies/legacy-position-reducer/index.js"
import { OrderRegistry } from "../domain/orders/order-registry.js"
import { makeOrderEventWorkflow } from "./order-event-workflow.js"
import { createHarvesterOrderEventAdapters } from "../bootstrap/create-harvester-order-event-adapters.js"

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE"
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT"
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset
})

function createOrderProviderProvenance({ includeProviderProvenance, providerInstanceId, accountId }) {
  return includeProviderProvenance
    ? {
      providerInstanceId,
      providerType: "binance",
      accountId,
    }
    : {}
}

function isTerminalOrderStatus({ status }) {
  return ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(status)
}

function makeOrder({
  side = "BUY",
  status = "PARTIALLY_FILLED",
  quantity = "1",
  executedQuantity = "0.5",
  brokerOrderId = "broker-order-1",
  clientOrderId = "h-dogeusdt-order-1",
  includeProviderProvenance = true,
  market: orderMarket = market,
  providerInstanceId = "binanceTestnet",
  accountId = "binance-primary",
} = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    ...createOrderProviderProvenance({
      includeProviderProvenance,
      providerInstanceId,
      accountId,
    }),
    market: orderMarket,
    side,
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
      asset: orderMarket.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: orderMarket.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: orderMarket.baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    ...(isTerminalOrderStatus({ status }) ? { completedAt: 2 } : {}),
  })
}

function makeFill({
  side = "BUY",
  tradeId = "1",
  quantity = "0.5",
  quoteQuantity = "50",
  brokerOrderId = "broker-order-1",
  clientOrderId = "h-dogeusdt-order-1",
  includeProviderProvenance = true,
  market: fillMarket = market,
} = {}) {
  return new Fill({
    tradeId,
    brokerOrderId,
    clientOrderId,
    ...(includeProviderProvenance ? {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
    } : {}),
    market: fillMarket,
    side,
    price: new Money({
      amount: "100",
      asset: fillMarket.quoteAsset
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: fillMarket.baseAsset
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: fillMarket.quoteAsset
    }),
    executedAt: 10,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createWorkflowCalls() {
  return {
    published: [],
    pauses: [],
    accounting: [],
    appliedAccounting: [],
    duplicateAccounting: [],
    buyFills: [],
    sellFills: [],
    completedCycles: [],
    cancellations: [],
    evaluations: [],
    buyExecutionPriceReads: [],
    legacyPositionReducerStops: [],
    accountSnapshotRefreshes: [],
  }
}

function createWorkflowState({ updateResult, activeOrders, registry } = {}) {
  const state = {
    registry: registry ?? {
      orders: [],
      applyUpdate: () => ({
        ...updateResult,
        registry: state.registry,
      }),
      getOwnership: () => undefined,
      getActiveOrders: () => activeOrders,
    },
    reconciledTerminalOrderClientIds: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    completedOrderTransitions: new Set(),
    shutdownRecoveryReplanSymbols: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    replacementIntents: new Set(),
    deferredEvaluations: new Set(),
    trailingBuy: new Map(),
    buyReferenceOverrides: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillsByOrder: new Map(),
  }
  return state
}

function createWorkflowEventPublisher({ calls } = {}) {
  return {
    publish: (event) => {
      calls.published.push(event)
      return toResult({ data: { accepted: true } })
    },
  }
}

function createWorkflowAccountingRecorder({ calls, accountedFillIds, accountingResult } = {}) {
  return async ({ fill }) => {
    calls.accounting.push(fill)
    if (accountedFillIds.has(fill.id)) {
      calls.duplicateAccounting.push(fill)
      return toResult({ data: { applied: false,
duplicate: true } })
    }
    const result = accountingResult
    if (result?.ok === true && result.data?.applied === true) {
      accountedFillIds.add(fill.id)
      calls.appliedAccounting.push(fill)
    } else if (result?.ok === true && result.data?.duplicate === true) {
      accountedFillIds.add(fill.id)
      calls.duplicateAccounting.push(fill)
    }
    return result
  }
}

function createWorkflowPairs({ terminalFills, externalOrdersPolicy }) {
  const symbols = new Set([
    market.symbol,
    ...terminalFills.map((fill) => fill.market.symbol),
  ])
  return Object.fromEntries([...symbols].map((symbol) => [symbol, {
    keepQuantity: "0",
    minProfit: "0.01",
    externalOrdersPolicy,
  }]))
}

function createWorkflowTransitionDependencies({
  calls,
  cancelAndReconcileRecoverySells,
  evaluateLatestTransition,
} = {}) {
  return {
    cancelAndReconcileRecoverySells: cancelAndReconcileRecoverySells ?? (async (input) => {
      calls.cancellations.push(input)
      return toResult({ data: {} })
    }),
    evaluateLatestTransition: evaluateLatestTransition ?? (async (input) => {
      calls.evaluations.push(input)
      return toResult({ data: {} })
    }),
  }
}

function createWorkflowEventOperations({ calls } = {}) {
  return {
    recordBuyExecutionFill: ({ fill }) => calls.buyFills.push(fill),
    recordSellExecutionFill: ({ fill }) => calls.sellFills.push(fill),
    pause: async (input) => calls.pauses.push(input),
    getReconciledBuyExecutionPrice: ({ order }) => {
      calls.buyExecutionPriceReads.push(order)
      return "100"
    },
  }
}

function createWorkflowNoopDependencies({ isStopping }) {
  return {
    resolveRecoveryManagedCancellation: () => false,
    isStopping,
    assertReconciledSellExecution: () => {},
  }
}

function createWorkflowCompletionDependencies({ calls, completeResult }) {
  return {
    completeRecoveryCycle: async (input) => {
      calls.completedCycles.push(input)
      return completeResult
    },
    publishRecoveryCycleNotCompleted: () => {},
  }
}

function createWorkflowAccountSnapshotRefresh({ calls, refreshAccountSnapshot } = {}) {
  return refreshAccountSnapshot ?? (async (input) => {
    calls.accountSnapshotRefreshes.push(input)
    return toResult({ data: { refreshed: true } })
  })
}

function createWorkflowCoreDependencies({ calls, terminalFills, externalOrdersPolicy, broker } = {}) {
  return {
    broker: broker ?? {
      getFills: async ({ symbol }) => toResult({
        data: terminalFills.filter((fill) => fill.market.symbol === symbol),
      }),
    },
    pairs: createWorkflowPairs({
      terminalFills,
      externalOrdersPolicy,
    }),
    eventPublisher: createWorkflowEventPublisher({ calls }),
  }
}

function createWorkflowDependencies({
  state,
  calls,
  terminalFills,
  broker,
  completeResult,
  externalOrdersPolicy,
  isStopping,
  accountingResult,
  updateAggressiveTradingAccounting,
  reconcileAggressiveGridBuyOrderTerminal,
  reconcileAggressiveGridSellOrderTerminal,
  updateLegacyPositionReducerAccounting,
  reconcileLegacyPositionReducerMixedSell,
  latchLegacyPositionReducerStop,
  refreshAccountSnapshot,
  getLegacyPositionReducerSellPlan,
  handleLegacyPositionReducerOrderStatus: legacyPositionReducerStatusHandler,
  cancelAndReconcileRecoverySells,
  evaluateLatestTransition,
} = {}) {
  return {
    state,
    ...createWorkflowCoreDependencies({
      calls,
      terminalFills,
      externalOrdersPolicy,
      broker,
    }),
    updateTradingAccounting: createWorkflowAccountingRecorder({
      calls,
      accountedFillIds: new Set(),
      accountingResult,
    }),
    updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations,
    reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal,
    updateLegacyPositionReducerAccounting,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
    refreshAccountSnapshot: createWorkflowAccountSnapshotRefresh({
      calls,
      refreshAccountSnapshot,
    }),
    getLegacyPositionReducerSellPlan,
    handleLegacyPositionReducerOrderStatus: legacyPositionReducerStatusHandler,
    ...createWorkflowEventOperations({ calls }),
    ...createWorkflowNoopDependencies({ isStopping }),
    ...createWorkflowTransitionDependencies({
      calls,
      cancelAndReconcileRecoverySells,
      evaluateLatestTransition,
    }),
    ...createWorkflowCompletionDependencies({
      calls,
      completeResult,
    }),
  }
}

function createWorkflowTestState({ updateResult, activeOrders, registry }) {
  const state = createWorkflowState({
    updateResult,
    activeOrders,
  })
  if (registry) {
    state.registry = registry
  }
  return state
}

const DEFAULT_WORKFLOW_OPTIONS = Object.freeze({
  updateResult: Object.freeze({
    applied: true,
    duplicate: false,
    stale: false,
  }),
  accountingResult: toResult({
    data: {
      applied: true,
      duplicate: false,
    },
  }),
  terminalFills: Object.freeze([]),
  completeResult: toResult({
    data: {
      eligible: true,
      freeQuantity: "0",
      realizedNetProfit: "1",
    },
  }),
  externalOrdersPolicy: "ignore",
  isStopping: () => false,
  activeOrders: Object.freeze([]),
  requireProviderProvenance: false,
  isCurrentProcessClientOrderId: () => false,
  handleLegacyPositionReducerOrderStatus,
})

function makeWorkflow(options = {}) {
  const resolvedOptions = {
    ...DEFAULT_WORKFLOW_OPTIONS,
    ...options,
  }
  const {
    updateResult,
    activeOrders,
    logger,
    registry,
    requireProviderProvenance,
    isCurrentProcessClientOrderId,
  } = resolvedOptions
  const calls = createWorkflowCalls()
  const state = createWorkflowTestState({
    updateResult,
    activeOrders,
    registry,
  })
  const dependencies = createWorkflowDependencies({
    ...resolvedOptions,
    state,
    calls,
  })
  const strategyAdapters = createHarvesterOrderEventAdapters({
    state,
    dependencies,
    recordBuyExecutionFill: dependencies.recordBuyExecutionFill,
    recordSellExecutionFill: dependencies.recordSellExecutionFill,
    latchLegacyPositionReducerStop: dependencies.latchLegacyPositionReducerStop,
  })
  const workflow = makeOrderEventWorkflow({
    ...dependencies,
    strategyOrderEventAdapters: resolvedOptions.strategyOrderEventAdapters ?? strategyAdapters.byStrategyId,
    defaultOrderEventAdapter: strategyAdapters.defaultOrderEventAdapter,
    getStrategySellPlan: dependencies.getLegacyPositionReducerSellPlan,
    reconcileMixedSell: dependencies.reconcileLegacyPositionReducerMixedSell,
    latchStrategyStop: dependencies.latchLegacyPositionReducerStop,
    logger,
    requireProviderProvenance,
    isCurrentProcessClientOrderId,
  })
  return {
    workflow,
    state,
    calls,
  }
}

function createConservativeOrderOwnership({ order } = {}) {
  return {
    clientOrderId: order.clientOrderId,
    strategyId: StrategyId.COIN_GRABBER,
    positionId: `conservative-position:${order.market.id}`,
    purpose: order.side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL",
  }
}

function createConservativeOrderRegistry({ orders } = {}) {
  return new OrderRegistry({
    orders,
    ownerships: orders.map((order) => createConservativeOrderOwnership({ order })),
  })
}

function createLifecycleRegistry({ currentOrder, ownership } = {}) {
  let registeredOrder = currentOrder
  const registry = {
    getOrder({ clientOrderId } = {}) {
      return clientOrderId === registeredOrder.clientOrderId ? registeredOrder : undefined
    },
    getOwnership() {
      return ownership
    },
    applyUpdate({ order } = {}) {
      if (order.status === "CANCELED" && registeredOrder.status === "FILLED") {
        return {
          stale: true,
          duplicate: false,
          registry,
        }
      }
      const previousOrder = registeredOrder
      registeredOrder = order
      return {
        applied: true,
        duplicate: false,
        stale: false,
        registry,
        previousOrder,
      }
    },
    getActiveOrders: () => [],
  }
  return registry
}

test("ignores unmatched manual orders under the default external-order policy", async () => {
  const order = makeOrder({
    brokerOrderId: "manual-order",
    clientOrderId: "manual-client-order",
    status: "OPEN",
    executedQuantity: "0",
  })
  const {
    workflow,
    calls
  } = makeWorkflow({
    updateResult: { unknown: true },
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId
    },
  })

  assert.equal(result.ok, true, "A manual order must remain a diagnostic-only external observation under ignore policy.")
  assert.equal(result.data.externalOrder, true, "The result must distinguish an ignored external order.")
  assert.deepEqual(calls.pauses, [], "Manual external orders must not pause the market under ignore policy.")
  assert.deepEqual(calls.accounting, [], "Manual executions must never update strategy accounting.")
})

test("ignores unmatched orders from a prior Harvester process under the default external-order policy", async () => {
  const order = makeOrder({
    brokerOrderId: "previous-session-order",
    clientOrderId: "h-abcdef0123456789abcdef-7",
    status: "OPEN",
    executedQuantity: "0",
  })
  const {
    workflow,
    calls,
  } = makeWorkflow({
    updateResult: { unknown: true },
    isCurrentProcessClientOrderId: () => false,
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId,
    },
  })

  assert.equal(result.ok, true, "An unmatched prior-session Harvester order must be treated as external to this process.")
  assert.equal(result.data.externalOrder, true, "The prior-session order must remain explicitly external.")
  assert.deepEqual(calls.pauses, [], "A prior-session order must not pause the current process market.")
  assert.deepEqual(calls.accounting, [], "A prior-session execution must never enter current-session accounting.")
})

test("keeps an unmatched order from the current Harvester process fail-closed", async () => {
  const registeredOrder = makeOrder({
    clientOrderId: "0123456789abcdef0123456789abcdef",
    brokerOrderId: "current-session-order-1",
    status: "OPEN",
    executedQuantity: "0",
  })
  const unmatchedCurrentSessionOrder = makeOrder({
    clientOrderId: "fedcba9876543210fedcba9876543210",
    brokerOrderId: "current-session-order-2",
    status: "OPEN",
    executedQuantity: "0",
  })
  const registry = new OrderRegistry({
    orders: [registeredOrder],
    ownerships: [createConservativeOrderOwnership({ order: registeredOrder })],
  })
  const {
    workflow,
    calls,
  } = makeWorkflow({
    registry,
    isCurrentProcessClientOrderId: (clientOrderId) => clientOrderId === unmatchedCurrentSessionOrder.clientOrderId,
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: unmatchedCurrentSessionOrder,
      clientOrderId: unmatchedCurrentSessionOrder.clientOrderId,
    },
  })

  assert.equal(result.ok, false, "An unregistered order from this process must remain an ownership-integrity failure.")
  assert.equal(result.failure.stage, "ORDER_REGISTRY_MATCH", "The current-session ownership failure must retain its stable stage.")
  assert.equal(calls.pauses[0]?.reason, "UNKNOWN_OR_EXTERNAL_ORDER_EVENT", "An unresolved current-session order must pause its market.")
  assert.deepEqual(calls.accounting, [], "An unresolved current-session order must not be accounted.")
})

test("keeps an unmatched current-process order fail-closed even when the registry is empty", async () => {
  const order = makeOrder({
    clientOrderId: "h-0123456789abcdef012345-2",
    brokerOrderId: "current-session-order-2",
    status: "OPEN",
    executedQuantity: "0",
  })
  const {
    workflow,
    calls,
  } = makeWorkflow({
    registry: new OrderRegistry({ orders: [] }),
    isCurrentProcessClientOrderId: (clientOrderId) => clientOrderId === order.clientOrderId,
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId,
    },
  })

  assert.equal(result.ok, false, "An unmatched ID from the active process namespace must remain fail-closed without a registered-order hint.")
  assert.equal(result.failure.stage, "ORDER_REGISTRY_MATCH", "The active-process ownership failure must retain its stable stage.")
  assert.equal(calls.pauses[0]?.reason, "UNKNOWN_OR_EXTERNAL_ORDER_EVENT", "An unresolved active-process order must pause its market.")
  assert.deepEqual(calls.accounting, [], "An unresolved active-process order must not mutate strategy accounting.")
})

test("rejects an event when broker and client IDs resolve to different registered orders", async () => {
  const brokerMatchedOrder = makeOrder({
    clientOrderId: "broker-matched-client",
    brokerOrderId: "broker-order-1",
  })
  const clientMatchedOrder = makeOrder({
    clientOrderId: "client-matched-client",
    brokerOrderId: "broker-order-2",
  })
  const registry = new OrderRegistry({
    orders: [brokerMatchedOrder, clientMatchedOrder],
  })
  const { workflow, calls } = makeWorkflow({ registry })
  const mismatchedOrder = makeOrder({
    clientOrderId: clientMatchedOrder.clientOrderId,
    brokerOrderId: brokerMatchedOrder.brokerOrderId,
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: mismatchedOrder,
      clientOrderId: mismatchedOrder.clientOrderId,
    },
  })

  assert.equal(result.ok, false, "Conflicting registered identities must fail closed.")
  assert.deepEqual(calls.accounting, [], "Conflicting identities must never mutate strategy accounting.")
})

test("resolves strategy ownership from the registered order when an exchange update only matches by broker ID", async () => {
  const registeredOrder = makeOrder({
    clientOrderId: "registered-harvester-client-id",
    brokerOrderId: "broker-order-ownership-match",
    status: "OPEN",
    executedQuantity: "0",
  })
  const exchangeUpdate = makeOrder({
    clientOrderId: "exchange-reported-client-id",
    brokerOrderId: registeredOrder.brokerOrderId,
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.5",
  })
  const registry = new OrderRegistry({
    orders: [registeredOrder],
    ownerships: [createConservativeOrderOwnership({ order: registeredOrder })],
  })
  const dispatchedOrders = []
  const { workflow } = makeWorkflow({
    registry,
    strategyOrderEventAdapters: {
      [StrategyId.COIN_GRABBER]: {
        async handleOrderStatus({ order }) {
          dispatchedOrders.push(order)
          return toResult({ data: { handled: true } })
        },
      },
    },
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: exchangeUpdate,
      clientOrderId: exchangeUpdate.clientOrderId,
    },
  })

  assert.equal(result.ok, true,
    "A broker-ID-matched update must use the canonical registered order for strategy ownership dispatch.")
  assert.equal(dispatchedOrders.length, 1,
    "The registered strategy adapter must receive the matched order status exactly once.")
  assert.equal(dispatchedOrders[0].clientOrderId, registeredOrder.clientOrderId,
    "Strategy dispatch must use the canonical Harvester clientOrderId, not an exchange-reported alias.")
})


test("does not infer current-process ownership from a malformed legacy client ID", async () => {
  const order = makeOrder({
    clientOrderId: "h-abcdef0123456789abcdef-malformed",
    brokerOrderId: "malformed-harvester-order",
    status: "OPEN",
    executedQuantity: "0",
  })
  const {
    workflow,
    calls,
  } = makeWorkflow({
    registry: new OrderRegistry({ orders: [] }),
    isCurrentProcessClientOrderId: () => false,
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId,
    },
  })

  assert.equal(result.ok, true, "An ID's spelling must not establish current-process ownership.")
  assert.equal(result.data.externalOrder, true, "Without explicit current-process metadata, the order remains external.")
  assert.deepEqual(calls.pauses, [], "A legacy-looking external ID must not pause the current process.")
  assert.deepEqual(calls.accounting, [], "An unowned order must never mutate strategy accounting.")
})

test("does not infer current-process ownership from a legacy-looking client ID", async () => {
  const order = makeOrder({
    clientOrderId: "h-abcdef0123456789abcdef-2",
    brokerOrderId: "unknown-process-order-2",
    status: "OPEN",
    executedQuantity: "0",
  })
  const {
    workflow,
    calls,
  } = makeWorkflow({
    registry: new OrderRegistry({ orders: [] }),
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId,
    },
  })

  assert.equal(result.ok, true, "A legacy-looking ID without current-process membership must remain external.")
  assert.equal(result.data.externalOrder, true, "An unmatched prior-process order must be explicitly classified as external.")
  assert.deepEqual(calls.pauses, [], "A prior-process order must not pause the current process.")
  assert.deepEqual(calls.accounting, [], "An unowned order must never mutate strategy accounting.")
})

test("applies partial BUY fills without advancing strategy evaluation", async () => {
  const order = makeOrder()
  const fill = makeFill()
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const {
    workflow,
    calls
  } = makeWorkflow({ registry })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: order,
      fill
    },
  })

  assert.equal(result.ok, true, "A canonical partial fill must be applied successfully.")
  assert.equal(result.data.waitingForFullFill, true, "A partial BUY must wait for its terminal order state.")
  assert.deepEqual(calls.accounting, [fill], "Only the canonical streamed fill is applied.")
  assert.deepEqual(calls.buyFills, [fill], "BUY execution totals must be updated from the actual fill.")
  assert.deepEqual(calls.evaluations, [], "A partial fill must not advance the strategy.")
  assert.deepEqual(calls.cancellations, [], "A partial fill without an active recovery SELL must not cancel orders.")
})

test("publishes registered provider provenance when an incoming order update omits it", async () => {
  const registeredOrder = makeOrder({
    status: "OPEN",
    executedQuantity: "0",
  })
  const incomingOrder = makeOrder({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.5",
    includeProviderProvenance: false,
  })
  const registry = new OrderRegistry({
    orders: [registeredOrder],
    ownerships: [createConservativeOrderOwnership({ order: registeredOrder })],
  })
  const {
    workflow,
    state,
    calls,
  } = makeWorkflow({ registry })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: incomingOrder,
      fill: makeFill(),
    },
  })

  assert.equal(result.ok, true, "A valid registered order update must be applied.")
  assert.equal(
    state.registry.getOrder({ clientOrderId: registeredOrder.clientOrderId }).providerInstanceId,
    "binanceTestnet",
    "The order registry must preserve the provider identity from the accepted order.",
  )
  const updatedEvent = calls.published.find((event) => event.name === "order.updated")
  assert.ok(updatedEvent, "An applied order update must publish its lifecycle event.")
  assert.equal(
    updatedEvent.data.providerInstanceId,
    "binanceTestnet",
    "The published order.updated event must retain the accepted provider instance identity.",
  )
  assert.equal(
    updatedEvent.data.providerType,
    "binance",
    "The published order.updated event must retain the provider type.",
  )
  assert.equal(
    updatedEvent.data.accountId,
    "binance-primary",
    "The published order.updated event must retain the account identity.",
  )
})

test("rejects a streamed fill whose broker identity conflicts with the registered order", async () => {
  const order = makeOrder()
  const fill = makeFill({ brokerOrderId: "different-broker-order" })
  const {
    workflow,
    calls
  } = makeWorkflow()

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: order,
      fill
    },
  })

  assert.equal(result.ok, false, "A fill with a different broker order ID must be rejected.")
  assert.equal(result.failure.category, "OWNERSHIP_INTEGRITY", "The mismatch must retain its ownership classification.")
  assert.equal(result.failure.stage, "FILL_ORDER_IDENTITY", "The mismatch must retain its stable failure stage.")
  assert.equal(calls.pauses[0].reason, "EXECUTION_FILL_ORDER_IDENTITY_MISMATCH", "The affected market must fail closed.")
  assert.deepEqual(calls.accounting, [], "Conflicting fill facts must never reach accounting.")
})

test("reconciles a terminal SELL before durably completing its recovery cycle", async () => {
  const order = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
  })
  const fill = makeFill({
    side: "SELL",
    quantity: "1",
    quoteQuantity: "100",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const {
    workflow,
    state,
    calls
  } = makeWorkflow({
    registry,
    terminalFills: [fill],
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order
    },
  })

  assert.equal(result.ok, true, "A terminal SELL with complete canonical fills must reconcile.")
  assert.deepEqual(calls.completedCycles, [{
    marketId: market.id,
    keepQuantity: "0",
    minProfit: "0.01",
    sellOrder: order,
  }], "Recovery-cycle completion must receive the exact canonical terminal SELL after fill reconciliation.")
  assert.equal(calls.sellFills.length, 1, "The terminal REST fill must be applied exactly once.")
  assert.equal(state.trailingBuy.get(market.symbol), true, "A completed recovery cycle must re-enable trailing BUY.")
  assert.equal(state.sellExecutionTotals.has(order.brokerOrderId), false, "Completed SELL execution totals must be reset.")
  assert.deepEqual(calls.pauses, [], "A fully reconciled and durably completed SELL must not pause the market.")
})

function createCollidingMarketTerminalFixture() {
  const otherBaseAsset = new Asset({
    id: "eth",
    code: "ETH",
  })
  const otherMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: otherBaseAsset,
    quoteAsset,
  })
  const firstOrder = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    brokerOrderId: "shared-broker-order",
    clientOrderId: "h-doge-terminal",
    providerInstanceId: "binance-primary",
    accountId: "account-primary",
  })
  const secondOrder = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    brokerOrderId: "shared-broker-order",
    clientOrderId: "h-eth-terminal",
    market: otherMarket,
    providerInstanceId: "binance-secondary",
    accountId: "account-secondary",
  })
  const fills = [
    makeFill({
      side: "SELL",
      quantity: "1",
      quoteQuantity: "100",
      brokerOrderId: "shared-broker-order",
      clientOrderId: firstOrder.clientOrderId,
      includeProviderProvenance: false,
    }),
    makeFill({
      side: "SELL",
      quantity: "1",
      quoteQuantity: "100",
      brokerOrderId: "shared-broker-order",
      clientOrderId: secondOrder.clientOrderId,
      market: otherMarket,
      includeProviderProvenance: false,
    }),
  ]
  return {
    firstOrder,
    secondOrder,
    fills,
    registry: createConservativeOrderRegistry({
      orders: [firstOrder, secondOrder],
    }),
  }
}

async function processTerminalOrder({ workflow, order }) {
  return workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
    },
  })
}

test("attributes terminal fill history by market when broker order IDs collide", async () => {
  const fixture = createCollidingMarketTerminalFixture()
  const { workflow, calls } = makeWorkflow({
    registry: fixture.registry,
    terminalFills: fixture.fills,
  })
  await processTerminalOrder({
    workflow,
    order: fixture.firstOrder,
  })
  await processTerminalOrder({
    workflow,
    order: fixture.secondOrder,
  })

  assert.deepEqual(
    calls.sellFills.map((fill) => [fill.market.symbol, fill.providerInstanceId, fill.accountId]),
    [
      ["DOGEUSDT", "binance-primary", "account-primary"],
      ["ETHUSDT", "binance-secondary", "account-secondary"],
    ],
    "Terminal history must use the order identity from the same market, never a colliding broker ID from another market.",
  )
})

test("uses the reconciled weighted BUY execution price after terminal fill history", async () => {
  const order = makeOrder({
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
  })
  const fill = makeFill({
    quantity: "1",
    quoteQuantity: "100"
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const {
    workflow,
    state,
    calls
  } = makeWorkflow({
    registry,
    terminalFills: [fill],
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order
    },
  })

  assert.equal(result.ok, true)
  assert.deepEqual(calls.buyExecutionPriceReads, [order])
  assert.equal(state.lastBuyPrices.get(market.symbol), "100")
})

test("rejects a TRADE event without a canonical Fill before accounting", async () => {
  const order = makeOrder()
  const {
    workflow,
    calls
  } = makeWorkflow()

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: order
    },
  })

  assert.equal(result.ok, false, "A TRADE report without a canonical Fill must fail.")
  assert.equal(result.failure.stage, "STREAM_FILL_MISSING", "The missing-fill failure stage must remain stable.")
  assert.deepEqual(calls.accounting, [], "Missing fill facts must not reach accounting.")
})


test("reconciles recovery SELL coverage after a BUY fill received during shutdown", async () => {
  const order = makeOrder({
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
  })
  const fill = makeFill({
    quantity: "1",
    quoteQuantity: "100"
  })
  const activeRecoverySell = makeOrder({
    side: "SELL",
    status: "OPEN",
    quantity: "2",
    executedQuantity: "0",
    brokerOrderId: "broker-recovery-sell",
    clientOrderId: "h-dogeusdt-recovery-sell",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const {
    workflow,
    state,
    calls
  } = makeWorkflow({
    registry,
    terminalFills: [fill],
    isStopping: () => true,
    activeOrders: [activeRecoverySell],
  })
  const event = {
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: order,
    fill,
  }

  const result = await workflow.processUserDataEventTransition({ event })

  assert.equal(result.ok, true, "A fully reconciled BUY fill during shutdown must remain accounted.")
  assert.deepEqual(calls.cancellations, [], "Recovery SELL cancellation waits until the shutdown event queue has drained.")
  assert.deepEqual(calls.evaluations, [], "A BUY fill during shutdown must not trigger an ordinary strategy evaluation.")
  assert.equal(state.shutdownRecoveryReplanSymbols.has(market.symbol), true, "The shutdown coordinator must receive a durable in-memory replan request.")
  assert.equal(state.lastBuyPrices.get(market.symbol), "100", "The final BUY VWAP must be retained for the final recovery plan.")
  assert.equal(state.trailingBuy.get(market.symbol), false, "A shutdown fill must not re-enable trailing BUY.")
  assert.equal(calls.appliedAccounting.length, 1, "The canonical BUY fill must be applied once.")

  const duplicate = await workflow.processUserDataEventTransition({ event })

  assert.equal(duplicate.ok, true, "A duplicate shutdown fill notification must be harmless.")
  assert.equal(calls.appliedAccounting.length, 1, "A duplicate fill must not be applied twice.")
  assert.equal(state.shutdownRecoveryReplanSymbols.size, 1, "A duplicate fill must not schedule another recovery replan.")
})

test("logs partial fills from reconciled order state with immutable strategy ownership", async () => {
  const previousOrder = makeOrder({
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
  })
  const partialOrder = makeOrder({
    status: "PARTIALLY_FILLED",
    quantity: "1",
    executedQuantity: "0.5",
  })
  const ownership = {
    clientOrderId: partialOrder.clientOrderId,
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "doge-coin-grabber",
    purpose: "CONSERVATIVE_BUY",
    cycleId: "doge-coin-grabber-cycle-1",
  }
  const registry = createLifecycleRegistry({
    currentOrder: previousOrder,
    ownership,
  })
  const logs = []
  const { workflow, calls } = makeWorkflow({
    registry,
    logger: {
      info: (entry) => logs.push(entry),
    },
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: partialOrder,
      fill: makeFill(),
    },
  })

  assert.equal(result.ok, true, "A reconciled partial fill must complete its order transition.")
  assert.equal(calls.accounting.length, 1, "The lifecycle log must follow canonical fill accounting.")
  assert.equal(logs.length, 1, "One meaningful partial-fill transition must produce one operator record.")
  assert.equal(logs[0].lifecycleStatus, "PARTIAL_FILL", "A partial execution must retain its canonical lifecycle status.")
  assert.equal(logs[0].strategyId, StrategyId.COIN_GRABBER, "Strategy identity must come from registered immutable ownership.")
  assert.equal(logs[0].executedQuantity, "0.5", "The lifecycle log must retain the exact executed quantity.")
  assert.equal(logs[0].remainingQuantity, "0.5", "The lifecycle log must retain the exact remaining quantity.")
  assert.equal(logs[0].detail, "Executed: 0.5 | Remaining: 0.5", "The lifecycle log must show exact executed and remaining quantities.")
  const orderUpdatedEvent = calls.published.find(({ name }) => name === "order.updated")
  assert.ok(orderUpdatedEvent, "A canonical partial-fill transition must publish the updated order event.")
  assert.deepEqual(
    orderUpdatedEvent.data.ownership,
    {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "doge-coin-grabber",
      purpose: "CONSERVATIVE_BUY",
      cycleId: "doge-coin-grabber-cycle-1",
    },
    "The order-updated event must carry the exact immutable ownership returned by OrderRegistry.",
  )
})

test("reports a stale cancellation after FILLED as an informational ignored event", async () => {
  const filledOrder = makeOrder({
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
  })
  const staleCancellation = makeOrder({
    status: "CANCELED",
    quantity: "1",
    executedQuantity: "1",
  })
  const ownership = {
    clientOrderId: filledOrder.clientOrderId,
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "doge-coin-grabber",
    purpose: "CONSERVATIVE_BUY",
  }
  const registry = createLifecycleRegistry({
    currentOrder: filledOrder,
    ownership,
  })
  const infoLogs = []
  const systemLogs = []
  const { workflow } = makeWorkflow({
    registry,
    logger: {
      info: (entry) => infoLogs.push(entry),
      system: (entry) => systemLogs.push(entry),
    },
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "CANCELED",
      executedOrder: staleCancellation,
    },
  })

  assert.equal(result.ok, true, "A stale cancellation must not overturn the already reconciled terminal order state.")
  assert.deepEqual(infoLogs, [], "A stale cancellation must never be presented as a strategy cancellation.")
  assert.equal(systemLogs.length, 1, "The contradictory exchange observation must remain visible as one system diagnostic.")
  assert.equal(systemLogs[0].lifecycleStatus, "STALE_CANCEL_IGNORED")
  assert.equal(systemLogs[0].orderStatus, "FILLED", "The diagnostic must name the current reconciled state.")
  assert.equal(systemLogs[0].strategyId, null, "A system diagnostic must not impersonate a strategy event.")
  assert.equal(systemLogs[0].strategyOwnershipStatus, "UNRESOLVED")
})


test("enriches a provider-less exchange fill from its already registered canonical order", async () => {
  const order = makeOrder()
  const rawFill = makeFill({ includeProviderProvenance: false })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const { workflow, calls } = makeWorkflow({ registry })
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: order,
      fill: rawFill,
    },
  })
  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(calls.accounting.length, 1)
  assert.deepEqual([
    calls.accounting[0].providerInstanceId,
    calls.accounting[0].providerType,
    calls.accounting[0].accountId,
    calls.accounting[0].clientOrderId,
  ], ["binanceTestnet", "binance", "binance-primary", order.clientOrderId])
})

test("fails closed and pauses when a legacy order has no recorded provider provenance", async () => {
  const order = makeOrder({ includeProviderProvenance: false })
  const fill = makeFill({ includeProviderProvenance: false })
  const { workflow, calls } = makeWorkflow({ requireProviderProvenance: true })
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: order,
      fill,
    },
  })
  assert.equal(result.ok, false)
  assert.deepEqual(calls.accounting, [], "Unattributed legacy fills must not reach accounting.")
  assert.equal(calls.pauses[0]?.reason, "EXECUTION_FILL_ORDER_IDENTITY_MISMATCH")
})


test("uses the registry-enriched provider identity when an exchange update omits adapter metadata", async () => {
  const pendingOrder = makeOrder({
    status: "PENDING",
    executedQuantity: "0",
    brokerOrderId: null,
  })
  const { registry } = OrderRegistry.empty().registerPending({
    order: pendingOrder,
    ownership: createConservativeOrderOwnership({ order: pendingOrder }),
  })
  const eventOrder = makeOrder({ includeProviderProvenance: false })
  const fill = makeFill({ includeProviderProvenance: false })
  const { workflow, calls } = makeWorkflow({ registry })
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: eventOrder,
      fill,
    },
  })
  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.deepEqual([
    calls.accounting[0].providerInstanceId,
    calls.accounting[0].providerType,
    calls.accounting[0].accountId,
  ], ["binanceTestnet", "binance", "binance-primary"])
})


test("routes Legacy Position Reducer-owned fills to LPR accounting without mutating Conservative accounting", async () => {
  const legacyPositionReducerOrder = makeOrder({
    clientOrderId: "h-arbusdt-rs-buy-1",
  })
  const legacyPositionReducerFill = makeFill({
    clientOrderId: legacyPositionReducerOrder.clientOrderId,
  })
  const ownership = {
    clientOrderId: legacyPositionReducerOrder.clientOrderId,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "doge-recovery-seller-position",
    purpose: "RECOVERY_BUY",
    cycleId: "doge-recovery-seller-cycle-1",
  }
  const registry = createLifecycleRegistry({
    currentOrder: legacyPositionReducerOrder,
    ownership,
  })
  const legacyPositionReducerAccountingCalls = []
  const { workflow, calls } = makeWorkflow({
    registry,
    updateLegacyPositionReducerAccounting: async ({ fill }) => {
      legacyPositionReducerAccountingCalls.push(fill)
      return toResult({ data: {
        applied: true,
        duplicate: false,
      } })
    },
  })

  const result = await workflow.processExecutionFillTransition({
    order: legacyPositionReducerOrder,
    fill: legacyPositionReducerFill,
  })

  assert.equal(result.ok, true, "A valid LPR-owned canonical fill must be applied through the LPR accounting workflow.")
  assert.deepEqual(legacyPositionReducerAccountingCalls, [legacyPositionReducerFill], "The LPR workflow must receive the canonical fill exactly once.")
  assert.deepEqual(calls.accounting, [], "An RS fill must never mutate Conservative Portfolio/RecoveryLedger accounting.")
  assert.deepEqual(calls.buyFills, [], "RS BUY fills must not enter Conservative BUY execution totals.")
})


test("stages streamed RS SELL fills for complete terminal mixed-SELL reconciliation", async () => {
  const legacyPositionReducerOrder = makeOrder({
    side: "SELL",
    clientOrderId: "h-arbusdt-rs-sell-1",
  })
  const legacyPositionReducerFill = makeFill({
    side: "SELL",
    clientOrderId: legacyPositionReducerOrder.clientOrderId,
  })
  const ownership = {
    clientOrderId: legacyPositionReducerOrder.clientOrderId,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "doge-recovery-seller-position",
    purpose: "RECOVERY_SELL",
    cycleId: "doge-recovery-seller-cycle-1",
  }
  const registry = createLifecycleRegistry({
    currentOrder: legacyPositionReducerOrder,
    ownership,
  })
  const legacyPositionReducerAccountingCalls = []
  const { workflow, calls } = makeWorkflow({
    registry,
    updateLegacyPositionReducerAccounting: async ({ fill }) => {
      legacyPositionReducerAccountingCalls.push(fill)
      return toResult({ data: {
        applied: true,
        duplicate: false,
      } })
    },
  })

  const result = await workflow.processExecutionFillTransition({
    order: legacyPositionReducerOrder,
    fill: legacyPositionReducerFill,
  })

  assert.equal(result.ok, true, "A canonical streamed RS SELL fill must be staged without committing either accounting projection.")
  assert.equal(result.data.stagedForTerminalReconciliation, true, "The staged result must make the terminal mixed-SELL barrier explicit.")
  assert.deepEqual(calls.sellFills, [legacyPositionReducerFill], "The canonical SELL fill must remain available to complete terminal history reconciliation.")
  assert.deepEqual(calls.accounting, [], "An RS SELL fill must never be applied to Conservative accounting.")
  assert.deepEqual(legacyPositionReducerAccountingCalls, [], "The RS mixed-SELL accounting workflow must wait for the complete terminal fill history.")
  assert.deepEqual(calls.pauses, [], "A valid partial RS SELL fill is expected evidence, not an accounting failure.")
})


function createProfitableMixedSellRecorder({ mixedSellReconciliations } = {}) {
  return async (input) => {
    mixedSellReconciliations.push(input)
    return toResult({
      data: {
        reconciled: true,
        profitability: { eligible: true },
      },
    })
  }
}

function createTerminalLegacyPositionReducerOrderFixture({
  terminalStatus,
  executedQuantity,
  fillQuantity,
}) {
  const previousOrder = makeOrder({
    side: "SELL",
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId: "h-arbusdt-rs-sell-terminal",
    brokerOrderId: "broker-rs-sell-terminal",
  })
  const terminalOrder = makeOrder({
    side: "SELL",
    status: terminalStatus,
    quantity: "1",
    executedQuantity,
    clientOrderId: previousOrder.clientOrderId,
    brokerOrderId: previousOrder.brokerOrderId,
  })
  const fill = makeFill({
    side: "SELL",
    quantity: fillQuantity,
    quoteQuantity: "100",
    clientOrderId: terminalOrder.clientOrderId,
    brokerOrderId: terminalOrder.brokerOrderId,
  })
  const ownership = {
    clientOrderId: terminalOrder.clientOrderId,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "doge-recovery-seller-position",
    purpose: "RECOVERY_SELL",
    cycleId: "doge-recovery-seller-cycle-1",
  }
  return {
    previousOrder,
    terminalOrder,
    fill,
    ownership,
  }
}

function createTerminalLegacyPositionReducerOrderEventFixture({
  terminalStatus = "FILLED",
  executedQuantity = "1",
  fillQuantity = "1",
  replacementAuthorized = false,
} = {}) {
  const orderFixture = createTerminalLegacyPositionReducerOrderFixture({
    terminalStatus,
    executedQuantity,
    fillQuantity,
  })
  const registry = createLifecycleRegistry({
    currentOrder: orderFixture.previousOrder,
    ownership: orderFixture.ownership,
  })
  const mixedSellReconciliations = []
  const { workflow, calls, state } = makeWorkflow({
    registry,
    terminalFills: [orderFixture.fill],
    reconcileLegacyPositionReducerMixedSell: createProfitableMixedSellRecorder({ mixedSellReconciliations }),
    latchLegacyPositionReducerStop: async (input) => {
      calls.legacyPositionReducerStops.push(input)
      return toResult({ data: { durable: true } })
    },
  })
  if (replacementAuthorized) {
    state.replacementIntents.add(market.symbol)
  }
  return {
    ...orderFixture,
    workflow,
    calls,
    state,
    mixedSellReconciliations,
  }
}

async function assertPartialTerminalSellStops({ terminalStatus } = {}) {
  const { terminalOrder, workflow, calls, mixedSellReconciliations } =
    createTerminalLegacyPositionReducerOrderEventFixture({
      terminalStatus,
      executedQuantity: "0.5",
      fillQuantity: "0.5",
    })
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: terminalOrder,
    },
  })
  assert.equal(mixedSellReconciliations.length, 1)
  assert.equal(result.ok, false)
  assert.equal(calls.legacyPositionReducerStops.length, 1)
  assert.equal(calls.legacyPositionReducerStops[0].reason, "RS_TERMINAL_SELL_NOT_FILLED_STOP")
  assert.equal(calls.legacyPositionReducerStops[0].order, terminalOrder)
  assert.equal(calls.pauses[0].reason, "RS_TERMINAL_SELL_NOT_FILLED_STOP")
  assert.deepEqual(calls.completedCycles, [])
}

test("durably stops after profitable partial CANCELED and EXPIRED Legacy Position Reducer SELLs", async () => {
  await assertPartialTerminalSellStops({ terminalStatus: "CANCELED" })
  await assertPartialTerminalSellStops({ terminalStatus: "EXPIRED" })
})

test("reconciles an explicitly repriced partial SELL without latching STOP", async () => {
  const fixture = createTerminalLegacyPositionReducerOrderEventFixture({
    terminalStatus: "CANCELED",
    executedQuantity: "0.5",
    fillQuantity: "0.5",
    replacementAuthorized: true,
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: fixture.terminalOrder,
    },
  })

  assert.equal(result.ok, true)
  assert.equal(fixture.mixedSellReconciliations.length, 1)
  assert.equal(fixture.calls.legacyPositionReducerStops.length, 0)
  assert.equal(fixture.calls.pauses.length, 0)
  assert.equal(
    fixture.state.reconciledTerminalOrderClientIds.has(fixture.terminalOrder.clientOrderId),
    true,
  )
})

test("routes terminal RS SELL fill history through mixed accounting without Conservative completion", async () => {
  const {
    terminalOrder,
    fill,
    workflow,
    calls,
    mixedSellReconciliations,
  } = createTerminalLegacyPositionReducerOrderEventFixture()
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: terminalOrder,
    },
  })

  assert.equal(result.ok, true, "A fully reconciled RS SELL must complete its strategy-owned terminal transition.")
  assert.equal(mixedSellReconciliations.length, 1, "The complete terminal history must be handed to RS mixed accounting exactly once.")
  assert.equal(mixedSellReconciliations[0].order, terminalOrder)
  assert.deepEqual(mixedSellReconciliations[0].canonicalFills, [fill])
  assert.deepEqual(calls.completedCycles, [], "RS SELL must never enter Conservative recovery-cycle completion.")
  assert.deepEqual(calls.sellFills, [fill], "The terminal canonical fill must be staged exactly once.")
})
function createUnderTargetLegacyPositionReducerOrderEventFixture() {
  const terminalOrder = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    clientOrderId: "h-arbusdt-rs-sell-under-target-1",
  })
  const fill = makeFill({
    side: "SELL",
    quantity: "1",
    quoteQuantity: "1",
    clientOrderId: terminalOrder.clientOrderId,
    brokerOrderId: terminalOrder.brokerOrderId,
  })
  const registry = createLifecycleRegistry({
    currentOrder: terminalOrder,
    ownership: {
      clientOrderId: terminalOrder.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "doge-recovery-seller-position",
      purpose: "RECOVERY_SELL",
      cycleId: "doge-recovery-seller-cycle-under-target-1",
    },
  })
  const { workflow, calls } = makeWorkflow({
    registry,
    terminalFills: [fill],
    reconcileLegacyPositionReducerMixedSell: async () => toResult({
      data: {
        profitability: {
          eligible: false,
        },
      },
    }),
    latchLegacyPositionReducerStop: async (input) => {
      calls.legacyPositionReducerStops.push(input)
      return toResult({
        data: {
          durable: true,
        },
      })
    },
  })
  return {
    terminalOrder,
    workflow,
    calls,
  }
}

test("durably latches global RS STOP after a reconciled FILLED SELL misses profitability", async () => {
  const { terminalOrder, workflow, calls } = createUnderTargetLegacyPositionReducerOrderEventFixture()
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: terminalOrder,
    },
  })

  assert.equal(result.ok, false,
    "A FILLED under-target SELL must not be reported as a successful terminal strategy transition.")
  assert.equal(calls.legacyPositionReducerStops.length, 1,
    "The adverse realized-profit result must durably latch account-wide STOP.")
  assert.equal(calls.legacyPositionReducerStops[0].order, terminalOrder,
    "The STOP evidence must identify the exact canonical terminal SELL.")
  assert.equal(calls.legacyPositionReducerStops[0].reason, "RS_TERMINAL_SELL_PROFITABILITY_STOP",
    "The durable STOP must use the stable under-target terminal reason.")
  assert.equal(calls.pauses[0].reason, "RS_TERMINAL_SELL_PROFITABILITY_STOP",
    "The affected market must also pause when the global STOP is latched.")
})
test("latches the durable global RS STOP when terminal mixed-SELL reconciliation is unavailable", async () => {
  const terminalOrder = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    clientOrderId: "h-arbusdt-rs-sell-stop-1",
  })
  const fill = makeFill({
    side: "SELL",
    quantity: "1",
    quoteQuantity: "100",
    clientOrderId: terminalOrder.clientOrderId,
    brokerOrderId: terminalOrder.brokerOrderId,
  })
  const registry = createLifecycleRegistry({
    currentOrder: terminalOrder,
    ownership: {
      clientOrderId: terminalOrder.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "doge-recovery-seller-position",
      purpose: "RECOVERY_SELL",
      cycleId: "doge-recovery-seller-cycle-stop-1",
    },
  })
  const { workflow, calls } = makeWorkflow({
    registry,
    terminalFills: [fill],
    latchLegacyPositionReducerStop: async (input) => {
      calls.legacyPositionReducerStops.push(input)
      return toResult({
        data: {
          durable: true,
        },
      })
    },
  })

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: terminalOrder,
    },
  })

  assert.equal(result.ok, false)
  assert.equal(calls.legacyPositionReducerStops.length, 1)
  assert.equal(calls.legacyPositionReducerStops[0].order, terminalOrder)
  assert.equal(calls.legacyPositionReducerStops[0].reason, "RS_TERMINAL_MIXED_SELL_RECONCILIATION_UNAVAILABLE")
  assert.equal(calls.pauses[0].reason, "RS_TERMINAL_MIXED_SELL_RECONCILIATION_UNAVAILABLE")
})

test("fails closed for a registered order owned by an unsupported strategy", async () => {
  const unsupportedOrder = makeOrder({
    clientOrderId: "h-dogeusdt-future-strategy-buy-1",
  })
  const unsupportedFill = makeFill({
    clientOrderId: unsupportedOrder.clientOrderId,
  })
  const ownership = {
    clientOrderId: unsupportedOrder.clientOrderId,
    strategyId: "FUTURE_strategy",
    positionId: "future-strategy-position",
    purpose: "FUTURE_BUY",
  }
  const registry = createLifecycleRegistry({
    currentOrder: unsupportedOrder,
    ownership,
  })
  const { workflow, calls } = makeWorkflow({ registry })

  const result = await workflow.processExecutionFillTransition({
    order: unsupportedOrder,
    fill: unsupportedFill,
  })

  assert.equal(result.ok, false, "Unsupported strategy ownership must not fall through to Conservative accounting.")
  assert.deepEqual(calls.accounting, [], "An unsupported strategy fill must not mutate Conservative accounting.")
  assert.equal(calls.pauses[0]?.reason, "EXECUTION_ACCOUNTING_FAILED", "Unsupported attribution must fail closed.")
})

function createRejectedLegacyPositionReducerOrderEventFixture() {
  const previousOrder = makeOrder({
    side: "SELL",
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId: "h-arbusdt-rs-sell-rejected-1",
    brokerOrderId: "broker-rs-sell-rejected-1",
  })
  const terminalOrder = makeOrder({
    side: "SELL",
    status: "REJECTED",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId: previousOrder.clientOrderId,
    brokerOrderId: previousOrder.brokerOrderId,
  })
  const registry = createLifecycleRegistry({
    currentOrder: previousOrder,
    ownership: {
      clientOrderId: previousOrder.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "doge-recovery-seller-position",
      purpose: "RECOVERY_SELL",
      cycleId: "doge-recovery-seller-cycle-rejected-1",
    },
  })
  const mixedSellReconciliations = []
  const { workflow, calls } = makeWorkflow({
    registry,
    terminalFills: [],
    reconcileLegacyPositionReducerMixedSell: async (input) => {
      mixedSellReconciliations.push(input)
      return toResult({
        data: {
          reconciled: true,
          profitability: { eligible: false },
        },
      })
    },
    latchLegacyPositionReducerStop: async (input) => {
      calls.legacyPositionReducerStops.push(input)
      return toResult({ data: { durable: true } })
    },
  })
  return {
    terminalOrder,
    workflow,
    calls,
    mixedSellReconciliations,
  }
}

test("routes a zero-fill REJECTED RS SELL through terminal mixed accounting without cycle completion", async () => {
  const { terminalOrder, workflow, calls, mixedSellReconciliations } =
    createRejectedLegacyPositionReducerOrderEventFixture()
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: terminalOrder,
    },
  })

  assert.equal(result.ok, false, "A zero-fill REJECTED RS SELL must fail closed and latch STOP.")
  assert.equal(calls.legacyPositionReducerStops.length, 1)
  assert.equal(calls.legacyPositionReducerStops[0].reason, "RS_TERMINAL_SELL_NOT_FILLED_STOP")
  assert.equal(calls.pauses[0].reason, "RS_TERMINAL_SELL_NOT_FILLED_STOP")
  assert.equal(mixedSellReconciliations.length, 1)
  assert.deepEqual(mixedSellReconciliations[0].canonicalFills, [])
  assert.deepEqual(calls.completedCycles, [])
  assert.deepEqual(calls.sellFills, [])
})

test("routes a GC-owned canonical fill to the GC accounting workflow", async () => {
  const order = makeOrder()
  const fill = makeFill()
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "gc-position-doge",
    purpose: "GRID_BUY",
  }
  const calls = []
  const registry = {
    getOwnership: () => ownership,
  }
  const workflow = makeWorkflow({
    registry,
    updateAggressiveTradingAccounting: async (input) => {
      calls.push(input)
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
  })

  const result = await workflow.workflow.processExecutionFillTransition({
    order,
    fill,
  })

  assert.equal(result.ok, true, "a valid GC-owned execution must reach the GC accounting workflow")
  assert.equal(calls.length, 1, "the GC accounting workflow must receive the execution exactly once")
  assert.equal(calls[0].fill, fill, "the canonical Fill must be preserved")
  assert.equal(calls[0].order, order, "the registered canonical order must be preserved")
  assert.equal(calls[0].ownership, ownership, "the immutable registered ownership must be preserved")
  assert.deepEqual(calls[0].allocations, [], "BUY execution must not invent SELL lot allocations")
})

test("routes a GC grid SELL with its registered originating BUY lot allocation", async () => {
  const order = makeOrder({
    side: "SELL",
    clientOrderId: "h-dogeusdt-gc-grid-sell",
  })
  const fill = makeFill({
    side: "SELL",
    tradeId: "gc-grid-sell-fill",
    quantity: "0.5",
    quoteQuantity: "50",
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "gc-position-doge",
    purpose: "GRID_SELL",
    inventoryLotId: "gc-buy-fill-1",
  }
  const calls = []
  const workflow = makeWorkflow({
    registry: {
      getOwnership: () => ownership,
    },
    updateAggressiveTradingAccounting: async (input) => {
      calls.push(input)
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
  })

  const result = await workflow.workflow.processExecutionFillTransition({
    order,
    fill,
  })

  assert.equal(result.ok, true, "a registered GC grid SELL must reach GC accounting")
  assert.deepEqual(calls[0].allocations, [{
    buyFillId: "gc-buy-fill-1",
    baseDebit: "0.5",
    netQuoteProceeds: "50",
  }], "actual net execution facts must be attributed to the originating BUY lot")
})


test("reconciles GC BUY fill history before releasing its terminal grid reservation", async () => {
  const order = makeOrder({
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    clientOrderId: "gc-grid-buy-terminal",
  })
  const fill = makeFill({
    quantity: "1",
    quoteQuantity: "100",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
  })
  const ownership = {
    clientOrderId: order.clientOrderId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "gc-doge-position",
    purpose: "GRID_BUY",
    brokerOrderId: order.brokerOrderId,
  }
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership,
  })
  const sequence = []
  const { workflow, state, calls } = makeWorkflow({
    registry,
    terminalFills: [fill],
    updateAggressiveTradingAccounting: async ({ fill: accountedFill, order: registeredOrder, ownership: registeredOwnership }) => {
      sequence.push("fill-accounted")
      assert.equal(accountedFill.id, fill.id)
      assert.equal(registeredOrder.brokerOrderId, order.brokerOrderId)
      assert.equal(registeredOwnership.purpose, "GRID_BUY")
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
    reconcileAggressiveGridBuyOrderTerminal: async ({ order: terminalOrder, ownership: terminalOwnership, canonicalFills }) => {
      sequence.push("terminal-reconciled")
      assert.equal(terminalOrder.clientOrderId, order.clientOrderId)
      assert.equal(terminalOwnership.purpose, "GRID_BUY")
      assert.deepEqual(canonicalFills.map((item) => item.id), [fill.id])
      return toResult({
        data: {
          reconciled: true,
        },
      })
    },
  })

  const result = await workflow.reconcileTerminalOrderFills({
    order,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.deepEqual(sequence, ["fill-accounted", "terminal-reconciled"])
  assert.equal(calls.pauses.length, 0)
  assert.ok(state.reconciledTerminalOrderClientIds.has(order.clientOrderId))
})


function createGcGridSellTerminalOrderFixture() {
  const order = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "0.5",
    executedQuantity: "0.5",
    clientOrderId: "gc-grid-sell-terminal",
  })
  const fill = makeFill({
    side: "SELL",
    tradeId: "gc-grid-sell-terminal-fill",
    quantity: "0.5",
    quoteQuantity: "60",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
  })
  const ownership = {
    clientOrderId: order.clientOrderId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "gc-doge-position",
    purpose: "GRID_SELL",
    inventoryLotId: "gc-originating-buy-fill",
  }
  return {
    order,
    fill,
    ownership,
    registry: createLifecycleRegistry({
      currentOrder: order,
      ownership,
    }),
  }
}

test("reconciles GC grid SELL fills before releasing the originating lot", async () => {
  const { order, fill, ownership, registry } = createGcGridSellTerminalOrderFixture()
  const sequence = []
  const { workflow, state, calls } = makeWorkflow({
    registry,
    terminalFills: [fill],
    updateAggressiveTradingAccounting: async ({
      fill: accountedFill,
      order: registeredOrder,
      ownership: registeredOwnership,
      allocations,
    }) => {
      sequence.push("fill-accounted")
      assert.equal(accountedFill.id, fill.id)
      assert.equal(registeredOrder.side, "SELL")
      assert.equal(registeredOwnership.purpose, "GRID_SELL")
      assert.equal(allocations[0].buyFillId, ownership.inventoryLotId)
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
    reconcileAggressiveGridSellOrderTerminal: async ({
      order: terminalOrder,
      ownership: terminalOwnership,
      canonicalFills,
    }) => {
      sequence.push("terminal-reconciled")
      assert.equal(terminalOrder.clientOrderId, order.clientOrderId)
      assert.equal(terminalOwnership.inventoryLotId, ownership.inventoryLotId)
      assert.deepEqual(canonicalFills.map((item) => item.id), [fill.id])
      return toResult({
        data: {
          reconciled: true,
          lotClosed: true,
        },
      })
    },
  })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.deepEqual(sequence, ["fill-accounted", "terminal-reconciled"])
  assert.equal(calls.pauses.length, 0)
  assert.ok(state.reconciledTerminalOrderClientIds.has(order.clientOrderId))
})


function createLegacyPositionReducerFilledBuyEventFixture() {
  const clientOrderId = "h-arbusdt-rs-buy-terminal-reevaluate"
  const brokerOrderId = "broker-rs-buy-terminal-reevaluate"
  const pendingOrder = makeOrder({
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId,
    brokerOrderId,
  })
  const filledOrder = makeOrder({
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    clientOrderId,
    brokerOrderId,
  })
  const fill = makeFill({
    quantity: "1",
    quoteQuantity: "100",
    clientOrderId,
    brokerOrderId,
  })
  const ownership = {
    clientOrderId,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "doge-recovery-seller-position",
    purpose: "RECOVERY_BUY",
    cycleId: "doge-recovery-seller-cycle-1",
  }
  const registry = createLifecycleRegistry({
    currentOrder: pendingOrder,
    ownership,
  })
  const legacyPositionReducerAccountingCalls = []
  const { workflow, state } = makeWorkflow({
    registry,
    terminalFills: [fill],
    updateLegacyPositionReducerAccounting: async ({ fill: accountedFill }) => {
      legacyPositionReducerAccountingCalls.push(accountedFill)
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
  })
  return {
    clientOrderId,
    filledOrder,
    fill,
    legacyPositionReducerAccountingCalls,
    workflow,
    state,
  }
}

function createLegacyPositionReducerSameTargetRegistry({ buyOrder, sellOrder } = {}) {
  const orders = new Map([
    [buyOrder.clientOrderId, buyOrder],
    [sellOrder.clientOrderId, sellOrder],
  ]);
  const positionId = "arb-rs-same-target-position";
  const cycleId = "arb-rs-same-target-cycle";
  const ownership = new Map([
    [buyOrder.clientOrderId, {
      clientOrderId: buyOrder.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId,
    }],
    [sellOrder.clientOrderId, {
      clientOrderId: sellOrder.clientOrderId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId,
      purpose: "RECOVERY_SELL",
      cycleId,
    }],
  ]);
  const registry = {
    getOrder: ({ clientOrderId }) => orders.get(clientOrderId),
    getOwnership: ({ clientOrderId }) => ownership.get(clientOrderId),
    applyUpdate: ({ order }) => {
      const previousOrder = orders.get(order.clientOrderId);
      orders.set(order.clientOrderId, order);
      return {
        applied: true,
        duplicate: false,
        stale: false,
        registry,
        previousOrder,
      };
    },
    getActiveOrders: ({ marketId, symbol } = {}) => [...orders.values()].filter((order) =>
      (marketId ? order.market.id === marketId : order.market.symbol === symbol) &&
      !isTerminalOrderStatus({ status: order.status })),
  };
  return {
    registry,
    orders,
  };
}

function createLegacyPositionReducerSameTargetWorkflow({
  registry,
  buyClientOrderId,
  sellClientOrderId,
  refreshAccountSnapshot,
  getLegacyPositionReducerSellPlan,
  cancelAndReconcileRecoverySells,
  evaluateLatestTransition,
  isStopping,
  latchLegacyPositionReducerStop,
} = {}) {
  const accountRefreshes = [];
  const sellPlanReads = [];
  const runtime = makeWorkflow({
    registry,
    isCurrentProcessClientOrderId: (clientOrderId) =>
      [buyClientOrderId, sellClientOrderId].includes(clientOrderId),
    updateLegacyPositionReducerAccounting: async () => toResult({
      data: {
        applied: true,
        duplicate: false,
      },
    }),
    refreshAccountSnapshot: refreshAccountSnapshot ?? (async (input) => {
      accountRefreshes.push(input);
      return toResult({ data: { refreshed: true } });
    }),
    getLegacyPositionReducerSellPlan: getLegacyPositionReducerSellPlan ?? (async (input) => {
      sellPlanReads.push(input);
      return toResult({
        data: {
          sellDecision: {
            decision: { outcome: "SUBMIT" },
            orderIntent: {
              quantity: "0.6",
              price: "100",
              type: "LIMIT",
            },
          },
        },
      });
    }),
    cancelAndReconcileRecoverySells,
    evaluateLatestTransition,
    isStopping,
    latchLegacyPositionReducerStop,
  });
  return {
    ...runtime,
    accountRefreshes,
    sellPlanReads,
  };
}

function createLegacyPositionReducerSameTargetFixture(options = {}) {
  const buyClientOrderId = "h-arbusdt-rs-buy-same-target";
  const pendingBuyOrder = makeOrder({
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId: buyClientOrderId,
    brokerOrderId: "broker-rs-buy-same-target",
  });
  const partialBuyOrder = makeOrder({
    status: "PARTIALLY_FILLED",
    quantity: "1",
    executedQuantity: "0.5",
    clientOrderId: buyClientOrderId,
    brokerOrderId: "broker-rs-buy-same-target",
  });
  const activeSellOrder = makeOrder({
    side: "SELL",
    status: options.activeSellStatus ?? "PARTIALLY_FILLED",
    quantity: "1",
    executedQuantity: "0.4",
    clientOrderId: "h-arbusdt-rs-sell-same-target",
    brokerOrderId: "broker-rs-sell-same-target",
  });
  const fill = makeFill({
    quantity: "0.5",
    quoteQuantity: "50",
    clientOrderId: buyClientOrderId,
    brokerOrderId: "broker-rs-buy-same-target",
  });
  const { registry, orders } = createLegacyPositionReducerSameTargetRegistry({
    buyOrder: pendingBuyOrder,
    sellOrder: activeSellOrder,
  });
  return {
    ...createLegacyPositionReducerSameTargetWorkflow({
      ...options,
      registry,
      buyClientOrderId,
      sellClientOrderId: activeSellOrder.clientOrderId,
    }),
    buyClientOrderId,
    partialBuyOrder,
    fill,
    orders,
  };
}

test("keeps the active Legacy Position Reducer SELL when a BUY fill leaves its target unchanged", async () => {
  const {
    workflow,
    calls,
    accountRefreshes,
    sellPlanReads,
    buyClientOrderId,
    partialBuyOrder,
    fill,
    orders,
  } = createLegacyPositionReducerSameTargetFixture();
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: partialBuyOrder,
      fill,
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.data.recoverySellUnchanged, true);
  assert.equal(result.data.reevaluate, false);
  assert.equal(accountRefreshes.length, 1);
  assert.equal(sellPlanReads.length, 1);
  assert.deepEqual(calls.cancellations, []);
  assert.deepEqual(calls.evaluations, []);
  assert.equal(orders.get(buyClientOrderId).status, "PARTIALLY_FILLED");
});


test("reconciles an UNKNOWN active Legacy Position Reducer SELL before preserving an unchanged target", async () => {
  const reconciliationCalls = []
  const canonicalOpenSell = makeOrder({
    side: "SELL",
    status: "PARTIALLY_FILLED",
    quantity: "1",
    executedQuantity: "0.4",
    clientOrderId: "h-arbusdt-rs-sell-same-target",
    brokerOrderId: "broker-rs-sell-same-target",
  })
  const fixture = createLegacyPositionReducerSameTargetFixture({
    activeSellStatus: "UNKNOWN",
    cancelAndReconcileRecoverySells: async (input) => {
      reconciliationCalls.push(input)
      return toResult({
        data: {
          reconciledOrders: [canonicalOpenSell],
        },
      })
    },
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(reconciliationCalls.length, 1,
    "An UNKNOWN SELL must be canonically reconciled before its target can be preserved.")
  assert.equal(reconciliationCalls[0].reconcileOnly, true,
    "An unchanged UNKNOWN SELL must be resolved without requesting cancellation.")
  assert.equal(reconciliationCalls[0].strategyId, "legacy-position-reducer")
  assert.equal(typeof reconciliationCalls[0].positionId, "string")
  assert.equal(typeof reconciliationCalls[0].cycleId, "string")
  assert.equal(result.ok, true)
  assert.equal(result.data.recoverySellUnchanged, true)
  assert.deepEqual(fixture.calls.cancellations, [],
    "Canonical reconciliation of an unchanged SELL must not cancel it.")
  assert.equal(fixture.orders.get(fixture.buyClientOrderId).status, "PARTIALLY_FILLED")
})

test("fails closed when an UNKNOWN active Legacy Position Reducer SELL cannot be canonically reconciled", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    activeSellStatus: "UNKNOWN",
    cancelAndReconcileRecoverySells: async () => ({
      ok: false,
      errors: [new Error("canonical RS SELL lookup unavailable")],
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /canonical RS SELL lookup unavailable/)
  assert.equal(fixture.sellPlanReads.length, 0,
    "An unresolved UNKNOWN SELL must not be treated as a valid target for repricing.")
  assert.deepEqual(fixture.calls.cancellations, [],
    "An unresolved UNKNOWN SELL must never be canceled or replaced.")
})


test("fails closed when refreshing the account snapshot for a Legacy Position Reducer BUY fill fails", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    refreshAccountSnapshot: async () => ({
      ok: false,
      errors: [new Error("account snapshot refresh failed")],
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /account snapshot refresh failed/)
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("fails closed when the Legacy Position Reducer SELL-plan preview fails", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => ({
      ok: false,
      errors: [new Error("SELL-plan preview unavailable")],
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /SELL-plan preview unavailable/)
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("latches STOP and preserves active SELL coverage when no replacement plan is eligible", async () => {
  const stopCalls = []
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: {
            outcome: "STOP",
            reasonCode: "RECOVERY_SELL_TARGET_NOT_ELIGIBLE",
          },
        },
      },
    }),
    latchLegacyPositionReducerStop: async (input) => {
      stopCalls.push(input)
      return toResult({ data: { durable: true } })
    },
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, true,
    "A durable RS STOP must defer repricing without triggering the global user-data safety halt.")
  assert.equal(result.data.replacementDeferred, true,
    "An ineligible target must be reported as a deferred replacement.")
  assert.equal(result.data.recoverySellReplanPending, true,
    "The Position must retain an explicit pending SELL-replan state.")
  assert.equal(stopCalls.length, 1,
    "The ineligible target must durably latch the Legacy Position Reducer STOP.")
  assert.equal(stopCalls[0].reason, "SELL_TARGET_NOT_ELIGIBLE",
    "The STOP must identify why replacement planning was refused.")
  assert.deepEqual(fixture.calls.cancellations, [],
    "An ineligible replacement must never cancel the existing SELL.")
  const activeSells = [...fixture.orders.values()].filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The existing Position SELL must remain the sole active SELL.")
  assert.equal(activeSells[0].status, "PARTIALLY_FILLED",
    "The existing SELL lifecycle state must remain unchanged.")
  assert.equal(fixture.partialBuyOrder.status, "PARTIALLY_FILLED",
    "The original BUY must remain open through its partial-fill lifecycle.")
})

test("fails closed when an ineligible SELL target has no durable STOP workflow", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: {
            outcome: "STOP",
            reasonCode: "RECOVERY_SELL_TARGET_NOT_ELIGIBLE",
          },
        },
      },
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /requires the durable STOP workflow/)
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("fails closed when persisting the ineligible-target STOP throws", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: {
              outcome: "STOP",
              reasonCode: "RECOVERY_SELL_TARGET_NOT_ELIGIBLE",
            },
        },
      },
    }),
    latchLegacyPositionReducerStop: async () => {
      throw new Error("durable STOP write failed")
    },
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "durable STOP write failed")
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("fails closed when the ineligible-target STOP is not durably acknowledged", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: {
            outcome: "STOP",
            reasonCode: "RECOVERY_SELL_TARGET_NOT_ELIGIBLE",
          },
        },
      },
    }),
    latchLegacyPositionReducerStop: async () => toResult({
      data: { durable: false },
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /not durably acknowledged/)
  assert.equal(result.errors[0].name, "LegacyPositionReducerStopAcknowledgementError",
    "A non-durable RS STOP acknowledgement must expose its owning typed failure.")
  assert.equal(result.errors[0].code, "HARVESTER_LPR_STOP_NOT_DURABLE",
    "A non-durable RS STOP acknowledgement must expose a stable diagnostic code.")
  assert.match(result.errors[0].cause?.message ?? "", /no eligible replacement SELL plan/,
    "The typed acknowledgement failure must preserve the original ineligible-target cause.")
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("defers Legacy Position Reducer BUY-fill repricing while shutdown is active", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    isStopping: () => true,
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.recoverySellReplanPending, true)
  assert.equal(result.data.shutdown, true)
  assert.equal(fixture.state.shutdownRecoveryReplanSymbols.has(fixture.partialBuyOrder.market.symbol), true)
  assert.deepEqual(fixture.calls.cancellations, [])
})

test("retains a deferred Legacy Position Reducer replacement when SELL cancellation is not yet final", async () => {
  const fixture = createLegacyPositionReducerSameTargetFixture({
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: { outcome: "SUBMIT" },
          orderIntent: {
            quantity: "0.6",
            price: "101",
            type: "LIMIT",
          },
        },
      },
    }),
    cancelAndReconcileRecoverySells: async () => toResult({
      data: { deferred: true },
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.replacementDeferred, true)
  assert.equal(result.data.reevaluate, false)
})

test("requests immediate Legacy Position Reducer reevaluation after a fully reconciled BUY fill", async () => {
  const {
    clientOrderId,
    filledOrder,
    fill,
    legacyPositionReducerAccountingCalls,
    workflow,
    state,
  } = createLegacyPositionReducerFilledBuyEventFixture()

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: filledOrder,
      fill,
    },
  })

  assert.equal(result.ok, true, "A fully filled Legacy Position Reducer BUY must pass complete canonical fill reconciliation.")
  assert.equal(result.data.reevaluate, true, "A terminal Legacy Position Reducer BUY must request evaluation after its inventory is accounted.")
  assert.deepEqual(legacyPositionReducerAccountingCalls, [fill], "The canonical BUY fill must be applied through Legacy Position Reducer accounting exactly once.")
  assert.equal(state.registry.getOrder({ clientOrderId }).status, "FILLED", "The shared order registry must expose the terminal BUY state before reevaluation.")
})

test("refreshes account custody again when the stale SELL cancellation path is already reconciled", async () => {
  const refreshes = []
  const fixture = createLegacyPositionReducerSameTargetFixture({
    refreshAccountSnapshot: async (input) => {
      refreshes.push(input.reason)
      return toResult({ data: { refreshed: true } })
    },
    getLegacyPositionReducerSellPlan: async () => toResult({
      data: {
        sellDecision: {
          decision: { outcome: "SUBMIT" },
          orderIntent: {
            quantity: "0.6",
            price: "101",
            type: "LIMIT",
          },
        },
      },
    }),
    cancelAndReconcileRecoverySells: async () => toResult({
      data: { deferred: false },
    }),
  })
  const result = await fixture.workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: fixture.partialBuyOrder,
      fill: fixture.fill,
    },
  })

  assert.equal(result.ok, true)
  assert.deepEqual(refreshes, [
    "LPR_BUY_FILL",
    "LPR_SELL_RECONCILED",
  ])
  assert.equal(result.data.accountSnapshotRefreshed, true)
  assert.equal(result.data.reevaluate, true)
})

test("defers Legacy Position Reducer BUY reevaluation while authoritative recovery is active", async () => {
  const {
    clientOrderId,
    filledOrder,
    fill,
    legacyPositionReducerAccountingCalls,
    workflow,
    state,
  } = createLegacyPositionReducerFilledBuyEventFixture()

  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: filledOrder,
      fill,
    },
    recoveryMode: true,
  })

  assert.equal(result.ok, true, "A fully filled Legacy Position Reducer BUY must remain valid during authoritative recovery.")
  assert.notEqual(result.data.reevaluate, true, "Recovery mode must not trigger a strategy evaluation before reconciliation barriers complete.")
  assert.equal(result.data.recoveryReplacementDeferred, true, "The BUY fill must leave an explicit deferred reevaluation outcome.")
  assert.equal(state.deferredEvaluations.has(filledOrder.market.symbol), true, "The market must be queued for reevaluation after recovery completes.")
  assert.deepEqual(legacyPositionReducerAccountingCalls, [fill], "The canonical BUY fill must still be accounted exactly once during recovery.")
  assert.equal(state.registry.getOrder({ clientOrderId }).status, "FILLED", "The shared order registry must retain the terminal BUY state during recovery.")
})

function createLegacyPositionReducerPartialBuyEventFixture() {
  const clientOrderId = "h-arbusdt-rs-buy-partial-recovery"
  const brokerOrderId = "broker-rs-buy-partial-recovery"
  const pendingOrder = makeOrder({
    status: "OPEN",
    quantity: "1",
    executedQuantity: "0",
    clientOrderId,
    brokerOrderId,
  })
  const partialOrder = makeOrder({
    status: "PARTIALLY_FILLED",
    quantity: "1",
    executedQuantity: "0.5",
    clientOrderId,
    brokerOrderId,
  })
  const fill = makeFill({
    quantity: "0.5",
    quoteQuantity: "50",
    clientOrderId,
    brokerOrderId,
  })
  const ownership = {
    clientOrderId,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "doge-recovery-seller-position-partial",
    purpose: "RECOVERY_BUY",
    cycleId: "doge-recovery-seller-cycle-partial",
  }
  const registry = createLifecycleRegistry({
    currentOrder: pendingOrder,
    ownership,
  })
  const legacyPositionReducerAccountingCalls = []
  const runtime = makeWorkflow({
    registry,
    updateLegacyPositionReducerAccounting: async ({ fill: accountedFill }) => {
      legacyPositionReducerAccountingCalls.push(accountedFill)
      return toResult({
        data: {
          applied: true,
          duplicate: false,
        },
      })
    },
  })
  return {
    ...runtime,
    partialOrder,
    fill,
    legacyPositionReducerAccountingCalls,
  }
}

test("defers partial Legacy Position Reducer BUY repricing while authoritative recovery is active", async () => {
  const {
    workflow,
    state,
    calls,
    partialOrder,
    fill,
    legacyPositionReducerAccountingCalls,
  } = createLegacyPositionReducerPartialBuyEventFixture()
  const result = await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: partialOrder,
      fill,
    },
    recoveryMode: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.recoverySellReplanPending, true)
  assert.equal(state.deferredEvaluations.has(partialOrder.market.symbol), true)
  assert.deepEqual(calls.evaluations, [])
  assert.deepEqual(legacyPositionReducerAccountingCalls, [fill])
})


test("Aggressive-owned terminal SELL never enters the Conservative recovery-cycle fallback", async () => {
  const order = makeOrder({
    side: "SELL",
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
    brokerOrderId: "aggressive-grid-sell-1",
    clientOrderId: "aggressive-grid-sell-client-1",
  })
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "aggressive-grid-position-1",
    purpose: "AGGRESSIVE_SELL",
  }
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership,
  })
  const { workflow, calls } = makeWorkflow({
    registry,
    terminalFills: [makeFill({
      side: "SELL",
      quantity: "1",
      quoteQuantity: "100",
      brokerOrderId: "aggressive-grid-sell-1",
      clientOrderId: "aggressive-grid-sell-client-1",
    })],
    resolveAggressiveSellFillAllocations: () => [],
    updateAggressiveTradingAccounting: async () => toResult({
      data: {
        applied: true,
        duplicate: false,
      },
    }),
  })

  await workflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executedOrder: order,
      clientOrderId: order.clientOrderId,
    },
  })

  assert.deepEqual(
    calls.completedCycles,
    [],
    "An Aggressive-owned SELL must be handled by its strategy adapter and must never trigger Conservative recovery-cycle completion.",
  )
})

test("fails closed when a registered execution fill has no durable strategy ownership", async () => {
  const order = makeOrder()
  const fill = makeFill()
  const loggerCalls = []
  const { workflow, calls } = makeWorkflow({
    registry: createLifecycleRegistry({ currentOrder: order }),
    logger: {
      error(data) {
        loggerCalls.push(data)
      },
    },
  })

  const result = await workflow.processExecutionFillTransition({
    order,
    fill,
  })

  assert.equal(result.ok, false)
  assert.deepEqual(calls.accounting, [],
    "An unresolved fill must not be routed to the Conservative accounting adapter.")
  assert.ok(
    loggerCalls.some((record) =>
      record.message === "ORDER_STRATEGY_OWNERSHIP_UNRESOLVED" &&
      record.strategyOwnershipStatus === "UNRESOLVED" &&
      record.strategyId === null,
    ),
    "Unresolved ownership must be explicit without inventing a strategy identity.",
  )
  assert.equal(
    calls.published.some((event) => event.name === HARVESTER_EVENT_NAMES.FILL_APPLIED),
    false,
    "An unowned fill must never publish a successful strategy accounting fact.",
  )
})
test("publishes applied fill lifecycle facts with the exact strategy owner registered for the order", async () => {
  const cases = [
    {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:cg:doge",
      purpose: "CONSERVATIVE_BUY",
    },
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position:lpr:doge",
      purpose: "RECOVERY_BUY",
      cycleId: "cycle:lpr:doge:1",
    },
  ]

  for (const ownership of cases) {
    const order = makeOrder({
      clientOrderId: `owned-${ownership.strategyId}`,
      brokerOrderId: `broker-owned-${ownership.strategyId}`,
    })
    const fill = makeFill({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const registry = createLifecycleRegistry({
      currentOrder: order,
      ownership,
    })
    const { workflow, calls } = makeWorkflow({
      registry,
      ...(ownership.strategyId === StrategyId.LEGACY_POSITION_REDUCER
        ? {
          updateLegacyPositionReducerAccounting: async () => toResult({
            data: {
              applied: true,
              duplicate: false,
            },
          }),
        }
        : {}),
    })

    const result = await workflow.processExecutionFillTransition({
      order,
      fill,
    })
    assert.equal(result.ok, true, `${ownership.strategyId} must apply its own registered fill.`)

    const fillEvent = calls.published.find(({ name }) =>
      name === HARVESTER_EVENT_NAMES.FILL_APPLIED,
    )
    assert.ok(fillEvent, "An applied fill must publish its lifecycle fact.")
    assert.equal(fillEvent.data.strategyId, ownership.strategyId)
    assert.equal(fillEvent.data.positionId, ownership.positionId)
    assert.equal(fillEvent.data.purpose, ownership.purpose)
    assert.equal(fillEvent.data.cycleId, ownership.cycleId)
  }
})

test("rejects a terminal canonical order whose broker and client IDs resolve to different registrations", async () => {
  const byBrokerOrder = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
    brokerOrderId: "broker-registered-a",
    clientOrderId: "client-registered-a",
  })
  const byClientOrder = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
    brokerOrderId: "broker-registered-b",
    clientOrderId: "client-registered-b",
  })
  const incoming = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
    brokerOrderId: byBrokerOrder.brokerOrderId,
    clientOrderId: byClientOrder.clientOrderId,
  })
  const registry = {
    orders: [byBrokerOrder, byClientOrder],
    getOrderByBrokerOrderId: () => byBrokerOrder,
    getOrder: () => byClientOrder,
    getOwnership: () => ({ strategyId: StrategyId.COIN_GRABBER }),
    getActiveOrders: () => [],
  }
  const { workflow } = makeWorkflow({ registry })

  await assert.rejects(
    async () => workflow.reconcileTerminalOrderFills({ order: incoming }),
    /identify different registered orders/,
  )
})

test("fails closed when a terminal order belongs to an unsupported strategy", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = {
    orders: [order],
    getOrderByBrokerOrderId: () => order,
    getOrder: () => order,
    getOwnership: () => ({ strategyId: "unregistered-strategy" }),
    getActiveOrders: () => [],
  }
  const { workflow } = makeWorkflow({ registry })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /unsupported registered strategy ownership/)
})



test("returns a failed broker fill-history response without attributing it to a registered order", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const { workflow } = makeWorkflow({
    registry,
    broker: {
      async getFills() {
        return toResult({ error: new Error("history unavailable") })
      },
    },
  })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.equal(result.failure.stage, "TERMINAL_FILL_HISTORY")
})

test("rejects ambiguous market-scoped broker order identity during terminal fill attribution", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = {
    orders: [
      order,
      makeOrder({
        status: "CANCELED",
        executedQuantity: "0",
        clientOrderId: "h-dogeusdt-conflicting-order",
      }),
    ],
    getOrderByBrokerOrderId: () => order,
    getOrder: () => order,
    getOwnership: () => createConservativeOrderOwnership({ order }),
  }
  const { workflow } = makeWorkflow({ registry })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? result.error?.message ?? "", /ambiguous within the requested market/)
})

test("does not select a strategy adapter for a terminal order with unresolved ownership", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const { workflow } = makeWorkflow()

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? result.error?.message ?? "", /explicit registered strategy ownership/)
})

test("rejects terminal orders whose durable owner has no registered strategy adapter", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: {
      clientOrderId: order.clientOrderId,
      strategyId: "UNSUPPORTED_STRATEGY",
      positionId: "unsupported-position",
      purpose: "UNSUPPORTED",
    },
  })
  const { workflow } = makeWorkflow({ registry })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? result.error?.message ?? "", /unsupported registered strategy ownership/)
})

test("skips Aggressive terminal reconciliation when the order purpose belongs to another Aggressive lifecycle", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: {
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "aggressive-position",
      purpose: "CONSERVATIVE_BUY",
    },
  })
  const { workflow } = makeWorkflow({ registry })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, true)
  assert.equal(result.data.reconciled, true)
})

test("passes non-canonical terminal order objects through reconciliation without fabricating registry identity", async () => {
  const order = {
    clientOrderId: "external-terminal-order",
    brokerOrderId: "external-terminal-broker-id",
    market,
    side: "BUY",
    status: "CANCELED",
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
  }
  const { workflow } = makeWorkflow()

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? result.error?.message ?? "", /explicit registered strategy ownership/)
})


test("skips terminal reconciliation when the owning adapter lacks that capability", async () => {
  const order = makeOrder({
    status: "CANCELED",
    executedQuantity: "0",
  })
  const registry = createLifecycleRegistry({
    currentOrder: order,
    ownership: createConservativeOrderOwnership({ order }),
  })
  const { workflow } = makeWorkflow({
    registry,
    strategyOrderEventAdapters: {
      [StrategyId.COIN_GRABBER]: {
        async applyExecutionFill() {
          return toResult({ data: { applied: true } })
        },
      },
    },
  })

  const result = await workflow.reconcileTerminalOrderFills({ order })

  assert.equal(result.ok, true)
  assert.equal(result.data.reconciled, true)
})
