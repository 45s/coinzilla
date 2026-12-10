import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  Balance,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../../src/domain/orders/order-registry.js"
import { createMixedSellFillAllocation } from "../../../../src/domain/strategies/recovery-seller/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../../../../src/domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../../../../src/domain/strategies/recovery-seller/legacy-position.js"
import { createLegacyPositionReducerRuntimeDispatch } from "../../../../src/bootstrap/create-legacy-position-reducer-runtime-dispatch.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../../src/domain/strategies/recovery-seller/evaluate-buy-decision.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../../../src/use-cases/strategies/recovery-seller/create-accounting-workflow.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../../src/use-cases/strategies/recovery-seller/create-order-submitter.js"
import { createLegacyPositionReducerStopWorkflow } from "../../../../src/use-cases/strategies/recovery-seller/create-stop-workflow.js"
import { makeOrderEventWorkflow } from "../../../../src/use-cases/order-event-workflow.js"

const baseAsset = new Asset({
  id: "zro",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})
const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: [
    "LIMIT_MAKER",
    "LIMIT",
  ],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.001",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  }),
}

function createStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      records.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
          record: fact,
        },
      }
    },
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
  }
}

function createSharedState() {
  return {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerSellReservations: new Map(),
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function createAccountSnapshot() {
  return {
    balances: [
      new Balance({
        free: new Quantity({
          amount: "100",
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: "1000",
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
  }
}

function createOfflineAcknowledgedOrder({ order, brokerOrderId }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: order.price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: order.quantity,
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

function createOfflineBroker({ placeOrderFailure = false } = {}) {
  let acknowledgedOrder
  let nextBrokerOrderId = 0
  let fills = []
  const calls = {
    placeOrder: 0,
    getFills: 0,
  }
  const broker = {
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    getFills: async () => {
      calls.getFills += 1
      return toResult({ data: fills })
    },
    placeOrder: async ({ order }) => {
      calls.placeOrder += 1
      acknowledgedOrder = createOfflineAcknowledgedOrder({
        order,
        brokerOrderId: `offline-broker-order-${++nextBrokerOrderId}`,
      })
      if (placeOrderFailure) {
        throw new Error("offline simulated acknowledgement timeout")
      }
      return {
        ok: true,
        data: acknowledgedOrder,
      }
    },
  }
  return {
    calls,
    broker,
    getAcknowledgedOrder: () => acknowledgedOrder,
    setFills: (nextFills) => {
      fills = nextFills
    },
  }
}
function createSubmitterFixture({ store, accounting, stopWorkflow, broker }) {
  const unresolved = []
  const submit = createLegacyPositionReducerOrderSubmitter({
    broker,
    legacyPositionReducerAccountingWorkflow: accounting,
    onDurableSubmissionIntent: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_INTENT",
      data: fact,
    }),
    onDurableSubmissionOutcome: async (fact) => store.append({
      factType: "ORDER_SUBMISSION_OUTCOME",
      data: fact,
    }),
    onUnresolvedSubmission: async (fact) => {
      unresolved.push(fact)
      return stopWorkflow.latch({
        explanation: "Offline integration observed an unresolved submission",
        orderIdentity: {
          clientOrderId: fact.order?.clientOrderId,
        },
      })
    },
    onSellReserved: async ({
      order,
      ownership,
      durableIntent,
    }) =>
      accounting.reserveSellCycle({
        order,
        ownership,
        durableIntent,
      }),
    canSubmit: () => true,
  })
  return {
    submit,
    unresolved,
  }
}

function createDispatchFixture({ accounting, stopWorkflow }) {
  const pairConfig = {
    enabled: true,
    investment: "100",
    orderQuantity: "5",
    sellQuantity: "50",
    minProfit: 0.01,
    thirdAssetFeeQuoteValue: "0",
    priceStepPercent: "0.05",
    makerPercent: 0,
    takerPercent: 0,
  }
  return createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow: accounting,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    legacyPositionReducerPairs: {
      ZROUSDT: pairConfig,
    },
    getLegacyPositionReducerMarketMetadata: async () => marketMetadata,
    getAccountSnapshot: async () => createAccountSnapshot(),
    getPortfolio: () => accounting.getPortfolio(),
    evaluateBuyDecision: evaluateLegacyPositionReducerBuyDecision,
  })
}

function createOrderEventState({ sharedState }) {
  return {
    get registry() {
      return sharedState.orderRegistry
    },
    set registry(registry) {
      sharedState.orderRegistry = registry
    },
    reconciledTerminalOrderClientIds: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    completedOrderTransitions: new Set(),
    shutdownRecoveryReplanSymbols: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    replacementIntents: new Map(),
    deferredEvaluations: new Map(),
    trailingBuy: new Map(),
    buyReferenceOverrides: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillsByOrder: new Map(),
  }
}

function createMixedSellEventReconciler({ accounting, sharedState }) {
  return async ({ order, canonicalFills }) => {
    const reconciliation = createMixedSellFillReconciliation({
      order,
      orderRegistry: sharedState.orderRegistry,
    })
    const allocations = canonicalFills.map((fill) =>
      createMixedSellFillAllocation({
        fill,
        orderRegistry: sharedState.orderRegistry,
        recoveryQuantity: "5",
        legacyQuantity: "50",
      }))
    let staged = reconciliation
    for (const allocation of allocations) {
      staged = stageMixedSellFillAllocation({
        reconciliation: staged,
        allocation,
      }).reconciliation
    }
    return accounting.reconcileTerminalMixedSell({
      reconciliation: staged,
      terminalOrder: order,
      canonicalFills,
      canonicalFillAllocations: allocations,
      minProfit: "0.01",
    })
  }
}

function createOrderEventCallbacks({
  accounting,
  stopWorkflow,
  sharedState,
  pauseCalls,
}) {
  return {
    updateTradingAccounting: async () => toResult({ data: { applied: true } }),
    updateLegacyPositionReducerAccounting: ({ fill }) =>
      accounting.applyBuyFill({ fill }),
    recordBuyExecutionFill: async () => {},
    recordSellExecutionFill: async () => {},
    pause: async (reason) => {
      pauseCalls.push(reason)
      return toResult({ data: { paused: true } })
    },
    reconcileLegacyPositionReducerMixedSell: createMixedSellEventReconciler({
      accounting,
      sharedState,
    }),
    latchLegacyPositionReducerStop: stopWorkflow.latch,
    resolveRecoveryManagedCancellation: () => false,
    cancelAndReconcileRecoverySells: async () =>
      toResult({ data: { reconciled: true } }),
    evaluateLatestTransition: async () =>
      toResult({ data: { evaluated: true } }),
    getReconciledBuyExecutionPrice: () => "2",
    assertReconciledSellExecution() {},
    completeRecoveryCycle: async () =>
      toResult({ data: { completed: true } }),
    publishRecoveryCycleNotCompleted: async () => {},
    isStopping: () => false,
    onUnownedExternalOrderObserved: async () => {},
    isCurrentProcessClientOrderId: () => true,
  }
}

function createOrderEventWorkflow({
  accounting,
  stopWorkflow,
  sharedState,
  offlineBroker,
}) {
  const pauseCalls = []
  const workflow = makeOrderEventWorkflow({
    state: createOrderEventState({ sharedState }),
    broker: offlineBroker.broker,
    eventPublisher: {
      publish: async () => toResult({ data: { published: true } }),
      flush: async () => toResult({ data: { flushed: true } }),
    },
    requireProviderProvenance: true,
    pairs: {
      [market.symbol]: {
        minProfit: "0.01",
        keepQuantity: "0",
      },
    },
    logger: {
      info() {},
      warn() {},
      error() {},
    },
    ...createOrderEventCallbacks({
      accounting,
      stopWorkflow,
      sharedState,
      pauseCalls,
    }),
  })
  const events = []
  return {
    events,
    pauseCalls,
    processUserDataEvent: async ({ event }) => {
      events.push(event)
      return workflow.processUserDataEventTransition({ event })
    },
  }
}

function createAccountingFixture({
  store,
  sharedState,
  market: scenarioMarket,
  fillAppendSnapshots,
  mixedSellAppendSnapshots,
  initialBuyPositionIdRef,
}) {
  const accountingRef = { current: null }
  let cycleSequence = 0
  const accounting = createLegacyPositionReducerAccountingWorkflow({
    sharedState,
    createCycleId: () => `integration-cycle-${++cycleSequence}`,
    onOperationalStateExecutionFill: async (fact) => {
      const position = accountingRef.current.getPortfolio().getPosition({
        marketId: scenarioMarket.id,
        positionId: initialBuyPositionIdRef.current ?? fact.positionId,
      })
      fillAppendSnapshots.push({
        positionExists: Boolean(position),
        baseQuantity: position?.baseQuantity.amount ?? "0",
      })
      return store.append({
        factType: "EXECUTION_FILL",
        data: fact,
      })
    },
    onOperationalStateRecoverySellerMixedSellReconciled: async (fact) => {
      const { current } = accountingRef
      const cycle = current.getCycleStateForMarket({ marketId: scenarioMarket.id })
      const recoveryPosition = current.getPortfolio().getPosition({
        marketId: scenarioMarket.id,
        positionId: cycle.positionId,
      })
      const legacyPosition = current.getLegacyPosition({ marketId: scenarioMarket.id })
      mixedSellAppendSnapshots.push({
        recoveryBaseQuantity: recoveryPosition?.baseQuantity.amount ?? "0",
        legacyRemainingQuantity: legacyPosition?.remainingQuantity ?? "0",
        cycleStatus: cycle.status,
      })
      return store.append({
        factType: "MIXED_SELL_RECONCILED",
        data: fact,
      })
    },
  })
  accountingRef.current = accounting
  return accounting
}

async function initializeLegacyInventory({ accounting }) {
  const result = await accounting.initializeLegacyPositions({
    records: [{
      market,
      position: createLegacyPosition({
        invested: "100",
        quantity: "50",
      }),
      accounting: createLegacyPositionAccounting(),
    }],
  })
  assert.equal(result.ok, true, `SELL fill reconciliation failed: ${JSON.stringify(result)}`)
}

function createIntegrationRuntime({
  store,
  accounting,
  stopWorkflow,
  sharedState,
  placeOrderFailure,
}) {
  const offlineBroker = createOfflineBroker({ placeOrderFailure })
  const submitter = createSubmitterFixture({
    store,
    accounting,
    stopWorkflow,
    broker: offlineBroker.broker,
  })
  const dispatch = createDispatchFixture({
    accounting,
    stopWorkflow,
  })
  const orderEvents = createOrderEventWorkflow({
    accounting,
    stopWorkflow,
    sharedState,
    offlineBroker,
  })
  return {
    offlineBroker,
    submitter,
    dispatch,
    orderEvents,
  }
}

async function createIntegrationFixture({ placeOrderFailure = false } = {}) {
  const store = createStore()
  const stopResult = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: store,
  })
  assert.equal(stopResult.ok, true, `Stop workflow initialization failed: ${JSON.stringify(stopResult)}`)
  const stopWorkflow = stopResult.data
  const sharedState = createSharedState()
  const fillAppendSnapshots = []
  const mixedSellAppendSnapshots = []
  const initialBuyPositionIdRef = { current: undefined }
  const accounting = createAccountingFixture({
    store,
    sharedState,
    market,
    fillAppendSnapshots,
    mixedSellAppendSnapshots,
    initialBuyPositionIdRef,
  })
  await initializeLegacyInventory({ accounting })
  const runtime = createIntegrationRuntime({
    store,
    accounting,
    stopWorkflow,
    sharedState,
    placeOrderFailure,
  })
  return {
    store,
    stopWorkflow,
    accounting,
    sharedState,
    ...runtime,
    fillAppendSnapshots,
    mixedSellAppendSnapshots,
    setInitialBuyPositionId: (positionId) => {
      initialBuyPositionIdRef.current = positionId
    },
  }
}

async function dispatchInitialBuy(fixture) {
  return fixture.dispatch({
    symbol: "ZROUSDT",
    state: {
      prices: new Map([
        [
          "ZROUSDT",
          {
            symbol: "ZROUSDT",
            price: "2.002",
          },
        ],
      ]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    authorizeLegacyPositionReducerAction: async ({ action }) => ({
      ok: true,
      data: {
        allowed: action.strategyId === "legacy-position-reducer",
      },
    }),
    submitLegacyPositionReducerOrder: fixture.submitter.submit,
  })
}

function assertAppliedBuyFillAccounting({ fixture, order, ownership }) {
  assertAppliedBuyFillAccounting({ fixture, order, ownership })
}

async function assertAppliedBuyFill({ fixture, order, ownership }) {
  const fill = new Fill({
    tradeId: "offline-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: "binance-offline-integration",
    providerType: "binance",
    accountId: "offline-integration-account",
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    executedAt: 3,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: "5",
    completedAt: 4,
  })
  fixture.offlineBroker.setFills([fill])
  const applied = await fixture.orderEvents.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: terminalOrder,
    },
  })
  assert.equal(applied.ok, true, `BUY fill event failed: ${JSON.stringify(applied)}`)
  assertLegacyPositionReducerOrderOwnership({
    accounting: fixture.accounting,
    order,
  })
  assert.equal(fixture.accounting.getBuyExecutionQuantity({
    cycleId: "integration-cycle-1",
  }), "5")
  assert.equal(fixture.accounting.getBuyExecutionVwap({
    cycleId: "integration-cycle-1",
  }), "2")
  assert.equal(fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: ownership.positionId,
  }).baseQuantity.amount, "5")
  assert.ok(fixture.store.records.some(({ factType }) =>
    factType === "EXECUTION_FILL"))
  assert.equal(fixture.fillAppendSnapshots.at(-1).positionExists, false,
    "The BUY Fill must be durably appended before Portfolio publication.")
  return {
    fill,
    terminalOrder,
  }
}
function assertLegacyPositionReducerOrderOwnership({ accounting, order }) {
  const ownership = accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(ownership?.strategyId, "legacy-position-reducer",
    "The order must retain canonical Legacy Position Reducer ownership.")
}

function createFilledOrder({
  order,
  executedQuantity,
  completedAt,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: order.market.baseAsset,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: completedAt,
    completedAt,
  })
}

async function dispatchAtPrice({
  fixture,
  price,
}) {
  return fixture.dispatch({
    symbol: "ZROUSDT",
    state: {
      prices: new Map([
        ["ZROUSDT", {
          symbol: "ZROUSDT",
          price,
        }],
      ]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    authorizeLegacyPositionReducerAction: async ({ action }) => ({
      ok: true,
      data: { allowed: action.strategyId === "legacy-position-reducer" },
    }),
    submitLegacyPositionReducerOrder: fixture.submitter.submit,
  })
}

async function submitAndAssertRecoverySell({
  fixture,
  ownership,
}) {
  const transition = await dispatchAtPrice({
    fixture,
    price: "2.1",
  })
  assert.equal(transition.ok, true, `SELL dispatch failed: ${JSON.stringify(transition)}`)
  assert.equal(transition.data?.submitted, true,
    `The real SELL policy must submit after its profitability trigger is reached: ${JSON.stringify(transition)}`)

  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "SELL")
  assert.ok(Number(order.originalQuantity.amount) > 5,
    "The mixed SELL must include recovery inventory and eligible legacy inventory.")
  const sellOwnership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.equal(sellOwnership.strategyId, "legacy-position-reducer")
  assert.equal(sellOwnership.purpose, "RECOVERY_SELL")
  assert.equal(sellOwnership.positionId, ownership.positionId)
  assert.equal(sellOwnership.cycleId, ownership.cycleId)
  assert.equal(fixture.accounting.getReservedSellCycle({
    cycleId: ownership.cycleId,
  }).clientOrderId, order.clientOrderId)
  assert.equal(fixture.submitter.unresolved.length, 0)
  return order
}

function createRecoverySellerSellFill({ order }) {
  return new Fill({
    tradeId: "offline-sell-trade-1",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market,
    side: "SELL",
    price: new Money({
      amount: "2.1",
      asset: quoteAsset,
    }),
    quantity: order.originalQuantity,
    quoteQuantity: new Money({
      amount: "115.5",
      asset: quoteAsset,
    }),
    executedAt: 5,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

async function reconcileRecoverySellFill({
  fixture,
  order,
  cycleId,
}) {
  const fill = createRecoverySellerSellFill({ order })
  const terminalOrder = createFilledOrder({
    order,
    executedQuantity: order.originalQuantity.amount,
    completedAt: 6,
  })
  fixture.offlineBroker.setFills([fill])
  const result = await fixture.orderEvents.processUserDataEvent({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: terminalOrder,
    },
  })
  assert.equal(result.ok, true, `Next BUY dispatch failed: ${JSON.stringify(result)}`)
  assertLegacyPositionReducerOrderOwnership({
    accounting: fixture.accounting,
    order,
  })
  const cycleOutcome = fixture.accounting.getCycleOutcome({ cycleId })
  const reservation = fixture.accounting.getReservedSellCycle({ cycleId })
  const durableMixedSellRecorded = fixture.store.records.some(({ factType }) =>
    factType === "MIXED_SELL_RECONCILED")
  assert.equal(cycleOutcome.status, "CLOSED")
  assert.equal(reservation, undefined)
  assert.equal(fixture.accounting.getActiveOrders().length, 0)
  const closedCycle = fixture.accounting.getCycleStateForMarket({
    marketId: market.id,
  })
  const closedPosition = fixture.accounting.getPortfolio().getPosition({
    marketId: market.id,
    positionId: closedCycle.positionId,
  })
  assert.equal(closedPosition?.baseQuantity.amount ?? "0", "0",
    "A fully recovered cycle must leave no active recovery quantity.")
  assert.equal(closedPosition?.spent.amount ?? "0", "0",
    "A profitable closed cycle must leave no outstanding recovery cost basis.")
  assert.equal(fixture.accounting.getLegacyPosition({
    marketId: market.id,
  }).remainingQuantity, "0")
  assert.equal(durableMixedSellRecorded, true,
    "The mixed-SELL accounting result must be durably recorded.")
  const appendSnapshot = fixture.mixedSellAppendSnapshots.at(-1)
  const mixedSellDurableBeforeProjectionCommit =
    appendSnapshot?.recoveryBaseQuantity === "5" &&
    appendSnapshot?.legacyRemainingQuantity === "50" &&
    appendSnapshot?.cycleStatus !== "CLOSED"
  return {
    applied: cycleOutcome.status === "CLOSED" && durableMixedSellRecorded,
    mixedSellDurableBeforeProjectionCommit,
    cycleClosed: cycleOutcome.status === "CLOSED",
    reservationReleased: reservation === undefined,
    durableMixedSellRecorded,
  }
}

async function submitNextCycleBuy({
  fixture,
  previousCycleId,
}) {
  const result = await dispatchAtPrice({
    fixture,
    price: "2.1",
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, true,
    `A closed prior cycle must allow the real BUY policy to submit the next cycle's initial BUY. Actual transition: ${JSON.stringify(result)}`)
  const order = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(order.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: order.clientOrderId,
  })
  assert.notEqual(ownership.cycleId, previousCycleId)
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  return {
    submitted: result.data.submitted,
    side: order.side,
    nextCycleIdentityDistinct: ownership.cycleId !== previousCycleId,
  }
}

async function completeInitialBuy({ fixture }) {
  const initialBuy = await dispatchInitialBuy(fixture)
  assert.equal(initialBuy.ok, true, `Initial BUY dispatch failed: ${JSON.stringify(initialBuy)}`)
  assert.equal(initialBuy.data?.submitted, true, `Initial BUY was not submitted: ${JSON.stringify(initialBuy)}`)
  const buyOrder = fixture.offlineBroker.getAcknowledgedOrder()
  assert.equal(buyOrder.side, "BUY")
  const ownership = fixture.accounting.getOrderRegistry().getOwnership({
    clientOrderId: buyOrder.clientOrderId,
  })
  assert.equal(ownership.purpose, "RECOVERY_BUY")
  fixture.setInitialBuyPositionId(ownership.positionId)
  await assertAppliedBuyFill({
    fixture,
    order: buyOrder,
    ownership,
  })
  assert.equal(fixture.accounting.getActiveOrders().length, 0)
  return {
    ownership,
    initialBuySubmitted: initialBuy.data.submitted,
  }
}
function assertThreeOrderSubmissionsWereDurable({ fixture }) {
  assert.deepEqual(fixture.store.records
    .filter(({ factType }) => ["ORDER_SUBMISSION_INTENT", "ORDER_SUBMISSION_OUTCOME"].includes(factType))
    .map(({ factType }) => factType), [
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
    "ORDER_SUBMISSION_INTENT",
    "ORDER_SUBMISSION_OUTCOME",
  ])
}

async function runNamedStep({ name, operation } = {}) {
  try {
    return await operation()
  } catch (error) {
    throw new Error(`RS-005-016 step ${name} failed: ${error.message}`, {
      cause: error,
    })
  }
}

async function completeRecoverySellAndNextCycle({ fixture, buyProgress }) {
  const sellOrder = await runNamedStep({
    name: "submitAndAssertRecoverySell",
    operation: () => submitAndAssertRecoverySell({
      fixture,
      ownership: buyProgress.ownership,
    }),
  })
  const sellAccounting = await runNamedStep({
    name: "reconcileRecoverySellFill",
    operation: () => reconcileRecoverySellFill({
      fixture,
      order: sellOrder,
      cycleId: buyProgress.ownership.cycleId,
    }),
  })
  const nextBuy = await runNamedStep({
    name: "submitNextCycleBuy",
    operation: () => submitNextCycleBuy({
      fixture,
      previousCycleId: buyProgress.ownership.cycleId,
    }),
  })
  await runNamedStep({
    name: "assertThreeOrderSubmissionsWereDurable",
    operation: async () => assertThreeOrderSubmissionsWereDurable({ fixture }),
  })
  return {
    sellOrder,
    sellAccounting,
    nextBuy,
  }
}

async function runRealPolicyRecoverySellScenario() {
  const fixture = await runNamedStep({
    name: "createIntegrationFixture",
    operation: () => createIntegrationFixture(),
  })
  const buyProgress = await runNamedStep({
    name: "completeInitialBuy",
    operation: () => completeInitialBuy({ fixture }),
  })
  const { sellOrder, sellAccounting, nextBuy } = await completeRecoverySellAndNextCycle({
    fixture,
    buyProgress,
  })
  return {
    output: {
      initialBuySubmitted: buyProgress.initialBuySubmitted,
      buyFillApplied: true,
      mixedSellSubmitted: sellOrder.side === "SELL",
      sellReservationCreated: true,
      terminalSellFillReconciled: sellAccounting.applied,
      durableMixedAccountingRecorded: sellAccounting.durableMixedSellRecorded,
      priorCycleClosed: sellAccounting.cycleClosed,
      sellReservationReleased: sellAccounting.reservationReleased,
      nextBuySubmitted: nextBuy.submitted,
      nextCycleIdentityDistinct: nextBuy.nextCycleIdentityDistinct,
    },
    evidence: {
      buyFillDurableBeforePortfolioCommit:
        fixture.fillAppendSnapshots[0]?.positionExists === false,
      mixedSellDurableBeforeProjectionCommit:
        sellAccounting.mixedSellDurableBeforeProjectionCommit,
      userDataEventCount: fixture.orderEvents.events.length,
      userDataEvents: fixture.orderEvents.events.map((event) => ({
        eventType: event.eventType,
        executionType: event.executionType,
        orderStatus: event.executedOrder.status,
      })),
      pauseCount: fixture.orderEvents.pauseCalls.length,
      offlineBrokerCalls: fixture.offlineBroker.calls,
    },
  }
}

const EXPECTED_SIMPLE_CYCLE = Object.freeze({
  initialBuySubmitted: true,
  buyFillApplied: true,
  mixedSellSubmitted: true,
  sellReservationCreated: true,
  terminalSellFillReconciled: true,
  durableMixedAccountingRecorded: true,
  priorCycleClosed: true,
  sellReservationReleased: true,
  nextBuySubmitted: true,
  nextCycleIdentityDistinct: true,
})

function createScenarioAssertions({ output, evidence }) {
  const assertions = Object.entries(EXPECTED_SIMPLE_CYCLE).map(([name, expected]) =>
    Object.freeze({
      name,
      passed: output[name] === expected,
      actual: output[name],
      expected,
    }))
  assertions.push(Object.freeze({
    name: "BUY Fill append precedes Portfolio publication",
    passed: evidence.buyFillDurableBeforePortfolioCommit,
    actual: evidence.buyFillDurableBeforePortfolioCommit,
    expected: true,
  }))
  assertions.push(Object.freeze({
    name: "mixed-SELL append precedes both accounting projection commits",
    passed: evidence.mixedSellDurableBeforeProjectionCommit,
    actual: evidence.mixedSellDurableBeforeProjectionCommit,
    expected: true,
  }))
  assertions.push(Object.freeze({
    name: "BUY and SELL terminal updates enter the production user-data event workflow",
    passed: evidence.userDataEventCount === 2 &&
      evidence.userDataEvents.every((event) =>
        event.eventType === "executionReport" &&
        event.executionType === "NEW" &&
        event.orderStatus === "FILLED"),
    actual: evidence.userDataEvents,
    expected: 2,
  }))
  assertions.push(Object.freeze({
    name: "all broker interactions use the deterministic offline broker port",
    passed: evidence.offlineBrokerCalls.placeOrder === 3 &&
      evidence.offlineBrokerCalls.getFills === 2,
    actual: evidence.offlineBrokerCalls,
    expected: {
      placeOrder: 3,
      getFills: 2,
    },
  }))
  assertions.push(Object.freeze({
    name: "the event workflow does not request an emergency pause",
    passed: evidence.pauseCount === 0,
    actual: evidence.pauseCount,
    expected: 0,
  }))
  return Object.freeze(assertions)
}

function createScenarioTrace({ evidence }) {
  return Object.freeze([
    Object.freeze({
      id: "initial-buy",
      kind: "production-application",
      label: "Dispatch the initial Legacy Position Reducer BUY",
      source: "createLegacyPositionReducerRuntimeDispatch",
    }),
    Object.freeze({
      id: "buy-terminal-event",
      kind: "production-event-workflow",
      label: "Reconcile the canonical BUY Fill from the terminal user-data event",
      source: "makeOrderEventWorkflow.processUserDataEventTransition",
      outputs: evidence.userDataEvents[0],
    }),
    Object.freeze({
      id: "recovery-sell",
      kind: "production-application",
      label: "Dispatch the mixed Legacy Position Reducer SELL",
      source: "createLegacyPositionReducerRuntimeDispatch",
    }),
    Object.freeze({
      id: "sell-terminal-event",
      kind: "production-event-workflow",
      label: "Reconcile the terminal SELL through the user-data event workflow",
      source: "makeOrderEventWorkflow.processUserDataEventTransition",
      outputs: evidence.userDataEvents[1],
    }),
    Object.freeze({
      id: "mixed-sell-accounting",
      kind: "production-application",
      label: "Commit the mixed SELL accounting through the terminal event callback",
      source: "createLegacyPositionReducerAccountingWorkflow.reconcileTerminalMixedSell",
    }),
    Object.freeze({
      id: "next-buy",
      kind: "production-application",
      label: "Submit the next BUY after the previous cycle closes",
      source: "createLegacyPositionReducerRuntimeDispatch",
    }),
  ])
}

export async function executeProductionSimpleCycleScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  if (!isDeepStrictEqual(input, definition.input)) {
    throw new Error("Scenario input must match the canonical deterministic cycle case")
  }
  const result = await runRealPolicyRecoverySellScenario()
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const assertions = createScenarioAssertions(result)
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: result.output,
    expected: EXPECTED_SIMPLE_CYCLE,
    assertions,
    passed: assertions.every((assertion) => assertion.passed),
    trace: createScenarioTrace({ evidence: result.evidence }),
    diagnostics: Object.freeze([]),
    source: "production-application-event-workflow",
  })
}
