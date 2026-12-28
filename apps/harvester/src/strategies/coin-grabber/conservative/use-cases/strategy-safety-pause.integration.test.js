import nodeTest from "node:test"
import assert from "node:assert/strict"
import {
  Asset,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createPositionId } from "../../../../domain/portfolio/position.js"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { RecoveryLedger, conservativeStrategyPolicy } from "../index.js"
import { createLatestTransitionEvaluator } from "../../../../bootstrap/create-latest-transition-evaluator.js"
import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { createSubmissionGate } from "../../../../shared/application/create-submission-gate.js"
import { createHarnessBroker } from "../../../../../test-support/conservative-trading-engine-harness.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { createPauseHandler } from "./create-strategy-safety-pause-workflow.js"
import { createHarvesterTradingEngine } from "../../../../bootstrap/harvester-runtime-setup.js"
import { createHarvesterTradingEngine as createSharedHarvesterTradingEngine } from "../../../../bootstrap/create-harvester-trading-engine.js"
import { createLegacyPositionReducerSubmissionPolicy } from "../../../../strategies/legacy-position-reducer/index.js"

const test = (...[name, ...args]) => nodeTest(
  `[strategy-safety-pause.integration.test.js] ${name}`,
  ...args,
)

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function getOwnedTestOrderPurpose({ strategyId, side }) {
  if (strategyId === StrategyId.LEGACY_POSITION_REDUCER) {
    return side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  }
  return side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL"
}

function createOwnedOrderRegistry({ orders } = {}) {
  return new OrderRegistry({
    orders,
    ownerships: orders.map((order) => {
      const strategyId = order.side === "SELL"
        ? StrategyId.LEGACY_POSITION_REDUCER
        : StrategyId.COIN_GRABBER
      return {
        clientOrderId: order.clientOrderId,
        strategyId,
        positionId: createPositionId({
          marketId: order.market.id,
          strategyId,
        }),
        purpose: getOwnedTestOrderPurpose({
          strategyId,
          side: order.side,
        }),
        ...(strategyId === StrategyId.LEGACY_POSITION_REDUCER
          ? { cycleId: `test-cycle:${order.clientOrderId}` }
          : {}),
      }
    }),
  })
}
const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
  unvalidatedConstraints: [],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.01",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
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

function createSafetyPauseAppConfig(externalOrdersPolicy = "ignore") {
  return {
    strategies: {
      [StrategyId.COIN_GRABBER]: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {
          DOGEUSDT: {
            enabled: true,
            investment: 1000,
            orderQuantity: 1,
            keepQuantity: 0.1,
            minProfit: 0.01,
            priceStepPercent: 0.05,
            makerPercent: 0,
            takerPercent: 0.075,
            externalOrdersPolicy,
          },
        },
      },
    },
  }
}

function createSafetyPauseBrokerState(options) {
  return createHarnessBroker({
    market,
    baseAsset,
    quoteAsset,
    marketMetadata,
    baseFreeBalance: options.baseFreeBalance ?? "0",
    quoteFreeBalance: options.quoteFreeBalance ?? "1000",
    cancelWithFill: options.cancelWithFill ?? false,
    cancelExecutedQuantity: options.cancelExecutedQuantity,
    cancelOrderStatus: options.cancelOrderStatus ?? "CANCELED",
    cancelOrderGate: options.cancelOrderGate,
    onCancelOrderStarted: options.onCancelOrderStarted,
    cancelFailure: options.cancelFailure ?? false,
    cancelThrow: options.cancelThrow ?? false,
    cancelNotSent: options.cancelNotSent ?? false,
    getTerminalFills: options.getTerminalFills ?? (() => []),
  })
}

function createSafetyPauseStrategyPolicy(options) {
  return options.strategyPolicy ?? conservativeStrategyPolicy
}

function createSafetyPauseEventPublisher(eventPublisher) {
  if (!eventPublisher) {
    return undefined
  }
  return {
    ...eventPublisher,
    flush: typeof eventPublisher.flush === "function"
      ? eventPublisher.flush
      : async () => ({
        ok: true,
        durable: true,
      }),
    flushWrites: typeof eventPublisher.flushWrites === "function"
      ? eventPublisher.flushWrites
      : async () => ({
        ok: true,
        durable: true,
      }),
  }
}

function createSafetyPauseAccounting({ options, brokerState }) {
  return async ({ fill }) => {
    if (options.accountingFailure) {
      return {
        ok: false,
        errors: [new Error("unsupported commission asset")],
      }
    }
    if (brokerState.accountedFillIds.has(fill.id)) {
      return {
        ok: true,
        data: {
          applied: false,
          duplicate: true,
        },
      }
    }
    brokerState.accountedFillIds.add(fill.id)
    brokerState.accountedFills.push(fill)
    const applied = options.accountingApplied === true
    return {
      ok: true,
      data: {
        applied,
        duplicate: !applied,
      },
    }
  }
}

function createSafetyPauseEngineCallbacks({ options, brokerState, state }) {
  return {
    getPortfolio: () => state.currentPortfolio,
    getRecoveryLedger: () => state.currentRecoveryLedger,
    getMarketMetadata: () => marketMetadata,
    getAccountSnapshot: () => brokerState.accountSnapshot,
    onPause: async ({ reason }) => brokerState.pauses.push(reason),
    onOperationalStateCancellationIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateCancellationOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    updateTradingAccounting: createSafetyPauseAccounting({
      options,
      brokerState,
    }),
    completeRecoveryCycle: async ({ marketId }) => {
      brokerState.completedCycles.push(marketId)
      return {
        ok: true,
        data: options.recoveryCompletion ?? {
          eligible: true,
          freeQuantity: "0.1",
          realizedNetProfit: "1.5",
        },
      }
    },
  }
}

function createSafetyPauseEngine({
    options,
    brokerState,
    state,
  }) {
  return createHarvesterTradingEngine({
    createHarvesterTradingEngine: createSharedHarvesterTradingEngine,
    createLatestTransitionEvaluator,
    broker: brokerState.broker,
    userDataState: options.userDataState ?? {
      ready: true,
      stopped: false,
      shutdownRequested: false,
    },
    accountSnapshotManagerRef: options.accountSnapshotManagerRef ?? {
      current: {
        hasUnownedOpenOrdersForSymbol: options.hasUnownedOpenOrdersForSymbol ?? (() => false),
        observeExternalOrder: async ({ symbol } = {}) => ({
          ok: true,
          data: { symbol },
        }),
      },
    },
    appConfig: createSafetyPauseAppConfig(options.externalOrdersPolicy),
    conservativeStrategyPolicy: createSafetyPauseStrategyPolicy(options),
    hasUnownedOpenOrdersForSymbol: options.hasUnownedOpenOrdersForSymbol ?? (() => false),
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    getAdditionalTrackedQuoteCashFlow: () => options.additionalTrackedQuoteCashFlow ?? [],
    getAdditionalTrackedBaseQuantity: () => options.additionalTrackedBaseQuantity ?? [],
    canTrade: () => true,
    isStopping: () => false,
    eventPublisher: createSafetyPauseEventPublisher(options.eventPublisher),
    onOperationalStateStrategyMarketPaused: options.onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised: options.onSafetyBlockerRaised,
    legacyPositionReducerWorkflow: options.legacyPositionReducerWorkflow,
    initialState: options.initialState,
    recoveredState: options.recoveredState ?? {
      journalFills: [],
      pausedMarkets: [],
      durablePausedMarkets: [],
      recoveryManagedPausedMarkets: [],
      recoveryManagedCancellationClientOrderIds: [],
      unrequestedTerminalOrderClientIds: [],
      replacementIntents: [],
      trailingBuyRepriceIntents: [],
      completedOrderClientIds: [],
      trailingBuySymbols: [],
      orderRegistry: options.initialState?.orderRegistry ?? new OrderRegistry(),
    },
    ...createSafetyPauseEngineCallbacks({
      options,
      brokerState,
      state,
    }),
  })
}

async function createSafetyPauseHarness(options = {}) {
  const brokerState = createSafetyPauseBrokerState(options)
  const state = {
    currentPortfolio: options.initialPortfolio ?? new Portfolio(),
    currentRecoveryLedger: options.initialRecoveryLedger ?? RecoveryLedger.empty({ market }),
  }
  const engine = createSafetyPauseEngine({
    options,
    brokerState,
    state,
  })
  const setupBookResult = options.skipInitialBookTicker
    ? {
      ok: true,
      data: {
        skipped: true,
      },
    }
    : await engine.processBookTicker({
      symbol: "DOGEUSDT",
      bookTicker: {
        symbol: "DOGEUSDT",
        bestBidPrice: "0.01",
        bestBidQuantity: "1",
        bestAskPrice: "1000",
        bestAskQuantity: "1",
        timestamp: 1,
      },
    })
  return {
    ...brokerState,
    engine,
    state,
    setupBookResult,
  }
}

function makeOrder({ side, clientOrderId, brokerOrderId, status = "OPEN", quantity = "1", executedQuantity = "0" }) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side,
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
    ...(status === "FILLED" ? { completedAt: 2 } : {}),
  })
}

function makeLateSellFill({ order, tradeId }) {
  return new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market,
    side: "SELL",
    price: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: order.originalQuantity.amount,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    executedAt: 10,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function makeActiveOrders() {
  return [
    makeOrder({
      side: "BUY",
      clientOrderId: "strategy-pause-buy-one",
      brokerOrderId: "broker-strategy-pause-buy-one",
    }),
    makeOrder({
      side: "BUY",
      clientOrderId: "strategy-pause-buy-two",
      brokerOrderId: "broker-strategy-pause-buy-two",
    }),
    makeOrder({
      side: "SELL",
      clientOrderId: "strategy-pause-recovery-sell",
      brokerOrderId: "broker-strategy-pause-recovery-sell",
    }),
  ]
}

function makeEventPublisher({ events, publish = () => ({ ok: true }) } = {}) {
  return {
    publish: (event) => {
      events.push(event)
      return publish(event)
    },
    flush: async () => ({
      ok: true,
      durable: true,
    }),
    flushWrites: async () => ({
      ok: true,
      durable: true,
    }),
  }
}

async function createUnknownOwnedBuyHarness({ buyOrder, raisedBlockers }) {
  const pauseFacts = []
  const harness = await createSafetyPauseHarness({
    initialState: {
      orderRegistry: createOwnedOrderRegistry({
        orders: [buyOrder],
      }),
    },
    strategyPolicy: {
      ...conservativeStrategyPolicy,
      evaluate: () => {
        throw new Error("forced strategy evaluation failure")
      },
    },
    skipInitialBookTicker: true,
    cancelThrow: true,
    onOperationalStateStrategyMarketPaused: async ({ symbol, reason }) => {
      pauseFacts.push({
        symbol,
        reason,
      })
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onSafetyBlockerRaised: async (blocker) => {
      raisedBlockers.push(blocker)
      return {
        ok: true,
        data: {
          durable: true,
          record: {
            data: {
              blockerId: "strategy-pause-blocker-1",
            },
          },
        },
      }
    },
    eventPublisher: makeEventPublisher({ events: [] }),
  })
  assert.equal(
    harness.engine.getOrderOwnership({ clientOrderId: buyOrder.clientOrderId })?.strategyId,
    StrategyId.COIN_GRABBER,
    "The cancellation fixture must preserve canonical Conservative ownership.",
  )
  assert.deepEqual(
    harness.engine.getActiveOrders().map((order) => order.clientOrderId),
    [buyOrder.clientOrderId],
    "The owned BUY must be visible to the Conservative cancellation workflow before the failure is injected.",
  )
  harness.pauseFacts = pauseFacts
  return harness
}

async function triggerStrategySafetyPause(harness) {
  return harness.engine.processMarketPrice({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "DOGEUSDT",
      price: "100",
      timestamp: 1,
    },
  })
}

async function getMarketSnapshot(engine) {
  const result = await engine.getOperatorMarketSnapshots()
  assert.equal(result.ok, true)
  return result.data.markets.find(({ symbol }) => symbol === "DOGEUSDT")
}


function describeSafetyPauseCancellationFailure({ result, harness }) {
  return {
    errors: result.errors?.map((error) => ({
      name: error.name,
      message: error.message,
      code: error.code,
    })),
    pauses: harness.pauses.map((pause) => ({
      reason: pause.reason,
      message: pause.error?.message,
    })),
    pauseFacts: harness.pauseFacts ?? [],
    pauseStateSnapshots: harness.pauseStateSnapshots ?? [],
    setupBookResult: {
      ok: harness.setupBookResult?.ok,
      errors: harness.setupBookResult?.errors?.map((error) => error.message),
    },
    cancellationStartDiagnostics: harness.cancellationStartDiagnostics ?? [],
    accountedFills: harness.accountedFills.map((fill) => ({
      id: fill.id,
      brokerOrderId: fill.brokerOrderId,
      quantity: fill.quantity.amount,
    })),
    cancellations: harness.cancellationIds,
    fillHistoryRequests: harness.getFillsRequests,
    canceledOrders: [...harness.canceledOrders.entries()].map(([brokerOrderId, order]) => ({
      brokerOrderId,
      clientOrderId: order.clientOrderId,
      status: order.status,
      executedQuantity: order.executedQuantity.amount,
    })),
    orders: harness.engine.getOrders().map((order) => ({
      clientOrderId: order.clientOrderId,
      status: order.status,
      executedQuantity: order.executedQuantity.amount,
    })),
  }
}

async function assertSafetyPauseCancellationCompleted({
  harness,
  buyOne,
  buyTwo,
  recoverySell,
  pauseFacts,
  pauseError,
}) {
  const result = await triggerStrategySafetyPause(harness)
  const cancellationDiagnostics = describeSafetyPauseCancellationFailure({
    result,
    harness,
  })
  assert.equal(result.ok, false)
  assert.deepEqual(harness.cancellationIds, [buyOne.brokerOrderId, buyTwo.brokerOrderId])
  assert.equal(
    harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === buyOne.clientOrderId).status,
    "CANCELED",
    `First BUY cancellation must reconcile its cumulative execution quantity. details=${JSON.stringify(cancellationDiagnostics)}`,
  )
  assert.equal(
    harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === buyTwo.clientOrderId).status,
    "CANCELED",
    `Second BUY cancellation must reconcile its cumulative execution quantity. details=${JSON.stringify(cancellationDiagnostics)}`,
  )
  assert.equal(harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === recoverySell.clientOrderId).status, "OPEN")
  assert.equal(harness.accountedFills.length, 2)
  assert.deepEqual(pauseFacts, [{
    symbol: "DOGEUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    error: pauseError,
  }])

  const duplicate = await harness.engine.processUserDataEvent({
    event: {
      executionType: "TRADE",
      executedOrder: harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === buyOne.clientOrderId),
      fill: harness.accountedFills[0],
    },
  })
  assert.equal(duplicate.ok, true)
  assert.equal(harness.accountedFills.length, 2)
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(snapshot.safetyPauseCancellation.status, "COMPLETE")
  assert.equal(snapshot.safetyPauseCancellation.canceled, 2)
  assert.deepEqual(snapshot.safetyPauseCancellation.unresolvedOrders, [])
}


function assertSafetyPausePublishedBeforeCancellation({ harnessRef, events, diagnostics }) {
  const engine = harnessRef.current?.engine
  const diagnostic = {
    engineAvailable: engine !== undefined,
    pausedMarkets: engine?.getPausedMarkets() ?? null,
    events: events.map((event) => event.name),
  }
  diagnostics.push(diagnostic)
  assert.deepEqual(
    diagnostic.pausedMarkets,
    ["DOGEUSDT"],
    `The market must be paused before the broker cancellation starts. details=${JSON.stringify(diagnostic)}`,
  )
  assert.ok(
    diagnostic.events.includes(HARVESTER_EVENT_NAMES.STRATEGY_PAUSED),
    `The pause event must be published before the broker cancellation starts. details=${JSON.stringify(diagnostic)}`,
  )
}

async function createStrategyEvaluationFailurePauseHarness() {
  const [buyOne, buyTwo, recoverySell] = makeActiveOrders()
  const events = []
  const pauseFacts = []
  const pauseStateSnapshots = []
  const cancellationStartDiagnostics = []
  const harnessRef = { current: null }
  const failure = new Error("forced strategy evaluation failure")
  const harness = await createSafetyPauseHarness({
    initialState: {
      orderRegistry: createOwnedOrderRegistry({
        orders: [buyOne, buyTwo, recoverySell],
      }),
    },
    strategyPolicy: {
      ...conservativeStrategyPolicy,
      evaluate: () => {
        throw failure
      },
    },
    skipInitialBookTicker: true,
    hasUnownedOpenOrdersForSymbol: () => true,
    externalOrdersPolicy: "ignore",
    cancelWithFill: true,
    cancelExecutedQuantity: "0.5",
    accountingApplied: true,
    onOperationalStateStrategyMarketPaused: async (fact) => {
      pauseFacts.push(fact)
      pauseStateSnapshots.push({
        pausedMarkets: harnessRef.current?.engine.getPausedMarkets() ?? null,
      })
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onCancelOrderStarted: () => assertSafetyPausePublishedBeforeCancellation({
      harnessRef,
      events,
      diagnostics: cancellationStartDiagnostics,
    }),
    eventPublisher: makeEventPublisher({ events }),
  })
  harness.cancellationStartDiagnostics = cancellationStartDiagnostics
  harness.pauseFacts = pauseFacts
  harness.pauseStateSnapshots = pauseStateSnapshots
  harnessRef.current = harness
  return {
    harness,
    buyOne,
    buyTwo,
    recoverySell,
    pauseFacts,
    pauseError: failure,
  }
}

test("gates BUYs before canceling only registered BUYs and reconciles cancellation-racing fills once", async () => {
  const {
    harness,
    buyOne,
    buyTwo,
    recoverySell,
    pauseFacts,
    pauseError,
  } = await createStrategyEvaluationFailurePauseHarness()

  await assertSafetyPauseCancellationCompleted({
    harness,
    buyOne,
    buyTwo,
    recoverySell,
    pauseFacts,
    pauseError,
  })
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(snapshot.safetyPauseCancellation.status, "COMPLETE")
  assert.equal(snapshot.safetyPauseCancellation.canceled, 2)
  assert.deepEqual(snapshot.safetyPauseCancellation.unresolvedOrders, [])
  assert.equal(harness.accountedFills.length, 2)
  assert.equal(harness.canceledOrders.size, 2)
})
function createLateRecoverySellEvent({ recoverySell }) {
  const filledSell = makeOrder({
    side: "SELL",
    clientOrderId: recoverySell.clientOrderId,
    brokerOrderId: recoverySell.brokerOrderId,
    status: "FILLED",
    quantity: "1",
    executedQuantity: "1",
  })
  return {
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: filledSell,
    fill: makeLateSellFill({
      order: filledSell,
      tradeId: "late-recovery-sell-fill",
    }),
  }
}

async function createLateLegacyPositionReducerSellHarness() {
  const [buyOne, buyTwo, recoverySell] = makeActiveOrders()
  const reconciledSellFills = []
  const legacyPositionReducerWorkflow = {
    reconcileTerminalMixedSellFromCanonicalOrder: async ({ order, canonicalFills }) => {
      assert.equal(order.status, "FILLED")
      reconciledSellFills.push(...canonicalFills)
      return {
        ok: true,
        data: {
          profitability: {
            eligible: true,
          },
        },
      }
    },
  }
  const harness = await createSafetyPauseHarness({
    legacyPositionReducerWorkflow,
    initialState: {
      orderRegistry: createOwnedOrderRegistry({
        orders: [buyOne, buyTwo, recoverySell],
      }),
    },
    strategyPolicy: {
      ...conservativeStrategyPolicy,
      evaluate: () => {
        throw new Error("force the safety pause before the late SELL report")
      },
    },
    accountingApplied: true,
    onOperationalStateStrategyMarketPaused: async () => ({
      ok: true,
      data: { durable: true },
    }),
    eventPublisher: makeEventPublisher({ events: [] }),
  })
  return {
    harness,
    buyOne,
    buyTwo,
    recoverySell,
    reconciledSellFills,
  }
}

async function assertLateSellSafetyPause({
  harness,
  buyOne,
  buyTwo,
  recoverySell,
}) {
  assert.deepEqual(
    harness.engine.getOrders().map(({ clientOrderId }) => clientOrderId),
    [buyOne.clientOrderId, buyTwo.clientOrderId, recoverySell.clientOrderId],
    "The fixture must seed all three current-process-owned orders before the strategy failure.",
  )
  const pauseResult = await triggerStrategySafetyPause(harness)
  assert.equal(pauseResult.ok, false, "The forced strategy evaluation failure must raise a safety pause.")
  assert.deepEqual(harness.engine.getPausedMarkets(), ["DOGEUSDT"])
  const pauseSnapshot = await getMarketSnapshot(harness.engine)
  const diagnostics = {
    pauseErrors: pauseResult.errors?.map(({ name, message, code }) => ({
      name,
      message,
      code,
    })),
    activeOrders: harness.engine.getActiveOrders().map(({ clientOrderId, status }) => ({
      clientOrderId,
      status,
    })),
    allOrders: harness.engine.getOrders().map(({ clientOrderId, status }) => ({
      clientOrderId,
      status,
    })),
    pause: pauseSnapshot.safetyPauseCancellation,
  }
  assert.deepEqual(
    harness.cancellationIds,
    [buyOne.brokerOrderId, buyTwo.brokerOrderId],
    `The safety pause must cancel only the two current-process-owned BUYs. diagnostics=${JSON.stringify(diagnostics)}`,
  )
}

async function assertLateSellAccounting({
  harness,
  recoverySell,
  reconciledSellFills,
}) {
  const event = createLateRecoverySellEvent({ recoverySell })
  const result = await harness.engine.processUserDataEvent({ event })
  assert.equal(
    result.ok,
    true,
    `A valid late recovery SELL fill must be accepted after the strategy safety pause: ${JSON.stringify(result)}`,
  )
  assert.equal(reconciledSellFills.length, 1, "The late recovery SELL fill must be reconciled exactly once.")
  assert.equal(
    harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === recoverySell.clientOrderId).status,
    "FILLED",
    "The canonical recovery SELL order must reflect its terminal FILLED report.",
  )
  assert.deepEqual(harness.engine.getPausedMarkets(), ["DOGEUSDT"])
  assert.equal(harness.orders.length, 0, "No new BUY or unrelated order may be submitted while the safety pause remains active.")

  const duplicate = await harness.engine.processUserDataEvent({ event })
  assert.equal(duplicate.ok, true, "An identical duplicate late SELL report must be accepted as an idempotent delivery.")
  assert.equal(reconciledSellFills.length, 1, "Duplicate delivery must not reconcile the late SELL fill a second time.")
  assert.deepEqual(harness.engine.getPausedMarkets(), ["DOGEUSDT"])
  assert.equal(harness.orders.length, 0, "Duplicate delivery must not trigger another strategy order submission.")
}

test("accounts a late Legacy Position Reducer SELL fill exactly once after safety pause without reopening BUYs", async () => {
  const fixture = await createLateLegacyPositionReducerSellHarness()
  await assertLateSellSafetyPause(fixture)
  await assertLateSellAccounting(fixture)
})

test("reports a complete safety pause when there are no owned BUYs", async () => {
  const harness = await createSafetyPauseHarness({
    strategyPolicy: {
      ...conservativeStrategyPolicy,
      evaluate: () => {
        throw new Error("forced strategy evaluation failure")
      },
    },
    eventPublisher: makeEventPublisher({
      events: [],
    }),
  })
  await triggerStrategySafetyPause(harness)
  assert.deepEqual(harness.cancellationIds, [])
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(snapshot.safetyPauseCancellation.status, "COMPLETE")
  assert.deepEqual(snapshot.safetyPauseCancellation.unresolvedOrders, [])
})

test("keeps an UNKNOWN owned BUY blocked and raises a durable safety blocker", async () => {
  const buyOrder = makeOrder({
    side: "BUY",
    clientOrderId: "strategy-pause-unknown-buy",
    brokerOrderId: "broker-strategy-pause-unknown-buy",
  })
  const raisedBlockers = []
  const harness = await createUnknownOwnedBuyHarness({
    buyOrder,
    raisedBlockers,
  })

  await triggerStrategySafetyPause(harness)
  assert.deepEqual(harness.cancellationIds, [buyOrder.brokerOrderId])
  assert.equal(harness.engine.getOrders()[0].status, "UNKNOWN")
  assert.equal(raisedBlockers.length, 1)
  assert.equal(raisedBlockers[0].scope, "MARKET")
  assert.equal(raisedBlockers[0].symbol, "DOGEUSDT")
  assert.equal(raisedBlockers[0].reason, "STRATEGY_SAFETY_PAUSE_INCOMPLETE")
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(snapshot.safetyPauseCancellation.status, "INCOMPLETE")
  assert.deepEqual(
    snapshot.safetyPauseCancellation.unresolvedOrders.map(({ clientOrderId, brokerOrderId, status }) => ({
      clientOrderId,
      brokerOrderId,
      status,
    })),
    [{
      clientOrderId: buyOrder.clientOrderId,
      brokerOrderId: buyOrder.brokerOrderId,
      status: "UNKNOWN",
    }],
  )
  assert.ok(snapshot.blockers.includes("STRATEGY_PAUSE_CANCELLATION_INCOMPLETE"))
})

async function createUnacknowledgedSafetyPauseHarness({
  buyOrder,
  raisedBlockers,
  events,
}) {
  return createSafetyPauseHarness({
    initialState: {
      orderRegistry: createOwnedOrderRegistry({
        orders: [buyOrder],
      }),
    },
    strategyPolicy: {
      ...conservativeStrategyPolicy,
      evaluate: () => {
        throw new Error("forced strategy evaluation failure")
      },
    },
    onOperationalStateStrategyMarketPaused: async () => ({
      ok: false,
      errors: [new Error("operational state store unavailable")],
    }),
    onSafetyBlockerRaised: async (blocker) => {
      raisedBlockers.push(blocker)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    eventPublisher: makeEventPublisher({
      events,
      publish: (event) => event.name === HARVESTER_EVENT_NAMES.STRATEGY_PAUSED
        ? {
          ok: false,
          errors: [new Error("pause event publication failed")],
        }
        : { ok: true },
    }),
  })
}

async function assertUnacknowledgedSafetyPauseSnapshot({ harness, buyOrder }) {
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(snapshot.safetyPauseCancellation.status, "INCOMPLETE")
  assert.equal(snapshot.safetyPauseCancellation.pauseFactPersisted, false)
  assert.equal(snapshot.safetyPauseCancellation.pauseEventPublished, false)
  assert.equal(snapshot.safetyPauseCancellation.canceled, 0)
  assert.deepEqual(
    snapshot.safetyPauseCancellation.unresolvedOrders.map(({ clientOrderId, status }) => ({
      clientOrderId,
      status,
    })),
    [{
      clientOrderId: buyOrder.clientOrderId,
      status: "OPEN",
    }],
    "The owned BUY remains unresolved because the durable pause boundary correctly prevented broker cancellation.",
  )
  assert.equal(
    harness.engine.getOrders().find(({ clientOrderId }) => clientOrderId === buyOrder.clientOrderId).status,
    "OPEN",
  )
  assert.ok(snapshot.blockers.includes("STRATEGY_PAUSE_CANCELLATION_INCOMPLETE"))
}

test("keeps the BUY gate active when pause fact persistence and publication fail", async () => {
  const buyOrder = makeOrder({
    side: "BUY",
    clientOrderId: "strategy-pause-durability-buy",
    brokerOrderId: "broker-strategy-pause-durability-buy",
  })
  const raisedBlockers = []
  const events = []
  const harness = await createUnacknowledgedSafetyPauseHarness({
    buyOrder,
    raisedBlockers,
    events,
  })

  const pauseResult = await triggerStrategySafetyPause(harness)
  assert.equal(pauseResult.ok, false, "An incomplete durable pause must fail closed.")
  assert.deepEqual(harness.engine.getPausedMarkets(), ["DOGEUSDT"])
  assert.deepEqual(harness.cancellationIds, [])
  assert.equal(raisedBlockers.length, 1)
  await assertUnacknowledgedSafetyPauseSnapshot({
    harness,
    buyOrder,
  })
})

test("continues Legacy Position Reducer evaluation when the Conservative strategy is safety-paused", async () => {
  const state = {
    shutdownBuyGate: false,
    paused: new Set(["DOGEUSDT"]),
    durablePausedMarkets: new Set(["DOGEUSDT"]),
    recoveryManagedPausedMarkets: new Set(),
    deferredEvaluations: new Set(),
  }
  let recoverySellEvaluations = 0
  const evaluate = createLatestTransitionEvaluator({
    state,
    pairs: { DOGEUSDT: { enabled: true } },
    legacyPositionReducerPairs: { DOGEUSDT: { enabled: true } },
    hasBlockingOpenOrdersForSymbol: () => false,
    isStopping: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    getCurrentMarketMetadata: () => marketMetadata,
    evaluateLegacyPositionReducerTransition: async ({ state: recoveryState }) => {
      assert.ok(recoveryState.paused.has("DOGEUSDT"))
      recoverySellEvaluations += 1
      return {
        ok: true,
        data: { submitted: true },
      }
    },
  })

  const result = await evaluate({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "DOGEUSDT",
      price: "100",
      timestamp: 1,
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.legacyPositionReducer.submitted, true)
  assert.equal(recoverySellEvaluations, 1)
})

function createLprRecoverySellGate() {
  return createSubmissionGate({
    state: {
      shutdownBuyGate: false,
      paused: new Set(["DOGEUSDT"]),
      durablePausedMarkets: new Set(["DOGEUSDT"]),
      recoveryManagedPausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
      volatilityProtection: new Map(),
      prices: new Map([
        ["DOGEUSDT", {
          price: "100",
          timestamp: 1,
        }],
      ]),
      books: new Map(),
    },
    isShutdownRecoverySubmissionAllowed: () => false,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    getVolatilityData: () => ({ ok: false }),
    isVolatilityProtectionEnabledForSymbol: () => false,
    isMarketBookFresh: () => true,
    isPostOnlyOrderCrossing: () => false,
    strategySubmissionPolicies: {
      [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerSubmissionPolicy(),
    },
  })
}

function createLprGateRequest({ side, purpose } = {}) {
  return {
    order: {
      market: { symbol: "DOGEUSDT" },
      side,
      type: "LIMIT",
    },
    purpose,
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr:dogeusdt",
      cycleId: "cycle-1",
      purpose,
    },
  }
}

test("allows only purpose-tagged LPR RECOVERY_SELL through the strategy safety BUY gate", () => {
  const gate = createLprRecoverySellGate()
  const recoverySell = gate(createLprGateRequest({
    side: "SELL",
    purpose: "RECOVERY_SELL",
  }))
  const ordinarySell = gate(createLprGateRequest({
    side: "SELL",
    purpose: "NORMAL_SELL",
  }))
  const recoveryBuy = gate(createLprGateRequest({
    side: "BUY",
    purpose: "RECOVERY_BUY",
  }))
  assert.equal(recoverySell.allowed, true)
  assert.equal(ordinarySell.allowed, false)
  assert.equal(recoveryBuy.allowed, false)
})


test("passes the durable safety blocker callback through Harvester engine composition", async () => {
  const buyOrder = makeOrder({
    side: "BUY",
    clientOrderId: "strategy-pause-composed-blocker",
    brokerOrderId: "broker-strategy-pause-composed-blocker",
  })
  const raisedBlockers = []
  const harness = await createUnknownOwnedBuyHarness({
    buyOrder,
    raisedBlockers,
  })
  await triggerStrategySafetyPause(harness)
  assert.equal(raisedBlockers.length, 1, "The durable safety blocker callback must reach the composed Harvester engine.")
  assert.equal(raisedBlockers[0].symbol, "DOGEUSDT", "The composed callback must retain the affected market identity.")
})

function describeStrategySafetyPauseFailure({ harness, result } = {}) {
  return JSON.stringify({
    pauseFacts: harness.pauseFacts,
    pausedMarkets: harness.engine.getPausedMarkets(),
    cancellationIds: harness.cancellationIds,
    pauseNotifications: harness.pauses,
    setupBookResult: {
      ok: harness.setupBookResult?.ok,
      errors: harness.setupBookResult?.errors?.map((error) => error.message),
    },
    cancellationResultErrors: result.errors?.map((error) => ({
      name: error.name,
      message: error.message,
      code: error.code,
    })),
    orders: harness.engine.getOrders().map((order) => ({
      clientOrderId: order.clientOrderId,
      status: order.status,
    })),
    raisedBlockers: harness.raisedBlockers,
  })
}

test("does not recursively retry a BUY cancellation when its failure raises the strategy safety pause", async () => {
  const buyOrder = makeOrder({
    side: "BUY",
    clientOrderId: "strategy-pause-recursive-cancel",
    brokerOrderId: "broker-strategy-pause-recursive-cancel",
  })
  const raisedBlockers = []
  const harness = await createUnknownOwnedBuyHarness({
    buyOrder,
    raisedBlockers,
  })

  const result = await harness.engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(
    result.ok,
    false,
    describeStrategySafetyPauseFailure({
      harness,
      result,
    }),
  )
  assert.deepEqual(
    harness.cancellationIds,
    [buyOrder.brokerOrderId],
    "A cancellation failure that raises a safety pause must not issue a recursive broker cancellation.",
  )
  assert.equal(
    harness.engine.getOrders()[0].status,
    "UNKNOWN",
    "The original unresolved broker outcome must remain explicitly UNKNOWN.",
  )
  const retryResult = await harness.engine.cancelOwnedBuyOrdersForShutdown({
    symbol: "DOGEUSDT",
    reason: "PROCESS_SHUTDOWN",
  })
  assert.equal(retryResult.ok, false, "An unresolved UNKNOWN BUY must remain fail-closed on subsequent shutdown attempts.")
  assert.deepEqual(
    harness.cancellationIds,
    [buyOrder.brokerOrderId],
    "An UNKNOWN BUY must not be submitted for cancellation again without authoritative reconciliation.",
  )
  const snapshot = await getMarketSnapshot(harness.engine)
  assert.equal(
    snapshot.safetyPauseCancellation?.status,
    "INCOMPLETE",
    `The strategy safety pause must remain incomplete while the owned BUY is UNKNOWN. details=${describeStrategySafetyPauseFailure({
      harness,
      result,
    })}`,
  )
})


nodeTest("keeps the strategy BUY gate latched when durable pause ports throw", async () => {
  const state = {
    paused: new Set(),
    durablePausedMarkets: new Set(),
    strategySafetyPauseStatuses: new Map(),
    strategySafetyPauseCancellationInProgress: new Set(),
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
  }
  const pause = createPauseHandler({
    state,
    onOperationalStateStrategyMarketPaused: async () => {
      throw new Error("pause fact store unavailable")
    },
    eventPublisher: {
      publish: async () => {
        throw new Error("pause event bus unavailable")
      },
    },
    onSafetyBlockerRaised: async () => {
      throw new Error("safety blocker store unavailable")
    },
    cancelOwnedBuyOrdersWithinTransition: async () => ({
      ok: true,
      data: {
        canceled: 0,
        reconciled: 0,
      },
    }),
  })
  const result = await pause({
    symbol: "ADAUSDT",
    reason: "STRATEGY_ORDER_VALIDATION_FAILED",
    error: new Error("invalid strategy decision"),
  })
  assert.equal(result.ok, false, "Throwing durable ports must leave the pause incomplete.")
  assert.ok(state.paused.has("ADAUSDT"), "The in-memory strategy BUY gate must remain latched.")
  assert.ok(state.durablePausedMarkets.has("ADAUSDT"), "The durable pause marker must not be cleared after port failure.")
  assert.equal(state.strategySafetyPauseStatuses.get("ADAUSDT").status, "INCOMPLETE")
})

nodeTest("returns the existing pause status for a reentrant strategy pause request", async () => {
  const previousStatus = {
    symbol: "ADAUSDT",
    status: "CANCELLING",
  }
  const state = {
    paused: new Set(["ADAUSDT"]),
    durablePausedMarkets: new Set(["ADAUSDT"]),
    strategySafetyPauseStatuses: new Map([["ADAUSDT", previousStatus]]),
    strategySafetyPauseCancellationInProgress: new Set(["ADAUSDT"]),
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
  }
  const pause = createPauseHandler({ state })
  const result = await pause({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(result.ok, true, "A reentrant request must observe the existing in-progress pause.")
  assert.equal(result.data, previousStatus)
})
