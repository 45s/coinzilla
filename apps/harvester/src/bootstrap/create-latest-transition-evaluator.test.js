import assert from "node:assert/strict"
import nodeTest from "node:test"

import { createLatestTransitionEvaluator } from "./create-latest-transition-evaluator.js"
import {
  captureAggressiveGridAnchor,
  createAggressiveGridRuntimeState,
  enterAggressiveGridRecovery,
  reconcileAggressiveGridRuntimeState,
} from "../strategies/coin-grabber/aggressive/domain/grid-runtime-state.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createStrategyLogger } from "../application/logging/create-strategy-logger.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-latest-transition-evaluator.test.js] ${name}`, ...testArgs)
}

function createDurableEventPublisherStub() {
  const eventPublisher = {
    publish: () => ({ ok: true }),
    flush: async () => ({
      ok: true,
      durable: true,
    }),
  }
  eventPublisher.flushWrites = async () => ({
    ok: true,
    durable: true,
  })
  return eventPublisher
}

function createTransitionTestPairConfig() {
  return {
    enabled: true,
    investmentLimit: "100",
    orderQuantity: "1",
    keepQuantity: 0,
    minProfit: 0.01,
    priceStepPercent: 0.05,
    fees: {
      makerRate: "0",
      takerRate: "0",
    },
  }
}

function createDependencies({ hardPause = false } = {}) {
  const symbol = "DOGEUSDT"
  const state = {
    shutdownBuyGate: true,
    paused: new Set([symbol]),
    recoveryManagedPausedMarkets: new Set([symbol]),
    durablePausedMarkets: hardPause ? new Set([symbol]) : new Set(),
    operatorPausedMarkets: new Set(),
    replacementIntents: new Set(),
    trailingBuyRepriceIntents: new Set(),
    recoveryManagedCancellationClientOrderIds: new Set(),
    deferredEvaluations: new Set(),
    prices: new Map([
      [symbol, {
        price: "100",
        timestamp: 1,
      }],
    ]),
    lastBuyPrices: new Map(),
    buyReferenceOverrides: new Map(),
    lastAdjustmentPrices: new Map(),
    marketPriceEventIds: new Map(),
    registry: {
      getActiveOrders: () => [],
    },
  }
  return {
    state,
    hasBlockingOpenOrdersForSymbol: () => false,
    isStopping: () => true,
    canTrade: () => false,
    isMarketPriceFresh: () => true,
    getCurrentMarketMetadata: () => ({
      market: {
        id: "DOGEUSDT",
      },
    }),
    nextEvaluationId: () => 1,
    getPortfolio: () => ({
      value: {},
      positions: [],
    }),
    getRecoveryLedger: () => ({
      value: {},
    }),
    pairs: { [symbol]: createTransitionTestPairConfig() },
    settings: {},
    logger: { debug: () => {} },
    eventPublisher: createDurableEventPublisherStub(),
    strategyPolicy: {
      evaluate: () => ({
        actions: [],
        reason: "NO_ACTION",
      }),
    },
  }
}

function createDustCompletionFixture() {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.delete(symbol)
  dependencies.state.recoveryManagedPausedMarkets.delete(symbol)
  dependencies.isStopping = () => false
  dependencies.canTrade = () => true
  dependencies.state.completedRecoverySellSymbols = new Set([symbol])
  dependencies.state.completedRecoverySellOrdersBySymbol = new Map([
    [symbol, {
      clientOrderId: "completed-sell",
      brokerOrderId: "completed-broker-sell",
    }],
  ])
  dependencies.state.trailingBuy = new Map()
  dependencies.pairs[symbol] = {
    enabled: true,
    keepQuantity: 1,
    minProfit: 0.01,
  }
  let evaluationCount = 0
  dependencies.strategyPolicy.evaluate = () => {
    evaluationCount += 1
    return evaluationCount === 1
      ? {
        actions: [{ side: "SELL" }],
        reason: "RESIDUAL_DUST",
        inventoryDisposition: {
          status: "EXCHANGE_CONSTRAINED_DUST",
          reason: "MIN_NOTIONAL",
        },
      }
      : {
        actions: [],
        reason: "NO_ACTION",
      }
  }
  let completionCount = 0
  dependencies.completeRecoveryCycle = async ({ marketId }) => {
    completionCount += 1
    assert.equal(marketId, symbol)
    return {
      ok: true,
      data: {
        eligible: true,
        freeQuantity: "1",
        realizedNetProfit: "0.01",
        dust: true,
      },
    }
  }
  return {
    dependencies,
    symbol,
    getEvaluationCount: () => evaluationCount,
    getCompletionCount: () => completionCount,
  }
}

test("re-evaluates Conservative policy after successful constrained-dust completion", async () => {
  const fixture = createDustCompletionFixture()
  const { dependencies, symbol } = fixture

  const result = await createLatestTransitionEvaluator(dependencies)({ symbol })

  assert.equal(result.ok, true)
  assert.equal(fixture.getEvaluationCount(), 2, "A successful dust completion must re-enter the shared Conservative evaluator.")
  assert.equal(fixture.getCompletionCount(), 1)
  assert.equal(dependencies.state.completedRecoverySellSymbols.has(symbol), false)
  assert.equal(dependencies.state.completedRecoverySellOrdersBySymbol.has(symbol), false)
  assert.equal(dependencies.state.trailingBuy.get(symbol), true)
})

test("allows shutdown recovery evaluation through a recovery-managed pause", async () => {
  const evaluate = createLatestTransitionEvaluator(createDependencies())
  const result = await evaluate({
    symbol: "DOGEUSDT",
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, true)
  assert.notEqual(result.data?.skipped, true)
})

test("keeps historical RS_recoverySeller-owned orders out of Conservative policy inputs", async () => {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  const legacyPositionReducerOrder = {
    clientOrderId: "legacy-position-reducer-buy-1",
    side: "BUY",
  }
  const cgOrder = {
    clientOrderId: "cg-buy-1",
    side: "BUY",
  }
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.delete(symbol)
  dependencies.state.recoveryManagedPausedMarkets.delete(symbol)
  dependencies.isStopping = () => false
  dependencies.canTrade = () => true
  dependencies.state.registry.getActiveOrders = () => [legacyPositionReducerOrder, cgOrder]
  dependencies.state.registry.getOwnership = ({ clientOrderId }) => ({
    strategyId: clientOrderId === "legacy-position-reducer-buy-1" ? "RS_recoverySeller" : "CG_coinGrabber",
  })
  let receivedOrders
  dependencies.strategyPolicy.evaluate = ({ activeOrders }) => {
    receivedOrders = activeOrders
    return {
      actions: [],
      reason: "NO_ACTION",
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({ symbol })

  assert.equal(result.ok, true)
  assert.deepEqual(
    receivedOrders,
    [cgOrder],
    "Conservative policy must receive its own active orders and exclude historical RS_recoverySeller-owned orders",
  )
})

test("evaluates Legacy Position Reducer-owned symbols through the shared transition when CG has no route", async () => {
  const dependencies = createDependencies()
  dependencies.legacyPositionReducerPairs = {
    ARBUSDT: {
      enabled: true,
    },
  }
  let legacyPositionReducerCalls = 0
  dependencies.evaluateLegacyPositionReducerTransition = async ({ symbol }) => {
    legacyPositionReducerCalls += 1
    return {
      ok: true,
      data: {
        symbol,
        submitted: true,
      },
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({ symbol: "ARBUSDT" })

  assert.equal(legacyPositionReducerCalls, 1)
  assert.equal(result.ok, true)
  assert.equal(result.data?.legacyPositionReducer?.submitted, true)
})

test("does not dispatch Legacy Position Reducer for a market without a Legacy Position Reducer execution route", async () => {
  const dependencies = createDependencies()
  dependencies.legacyPositionReducerPairs = {
    OTHERUSDT: {
      enabled: true,
    },
  }
  let legacyPositionReducerCalls = 0
  dependencies.evaluateLegacyPositionReducerTransition = async () => {
    legacyPositionReducerCalls += 1
    return {
      ok: true,
      data: {},
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  await evaluate({ symbol: "ARBUSDT" })

  assert.equal(legacyPositionReducerCalls, 0,
    "The shared engine must dispatch Legacy Position Reducer only for markets explicitly owned by Legacy Position Reducer.")
})

test("logs Legacy Position Reducer evaluation start and decisions with the canonical strategy identity", async () => {
  const dependencies = createDependencies()
  dependencies.legacyPositionReducerPairs = {
    ARBUSDT: {
      enabled: true,
    },
  }
  const records = []
  dependencies.legacyPositionReducerLogger = createStrategyLogger({
    logger: {
      debug: (record) => records.push(record),
    },
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  dependencies.evaluateLegacyPositionReducerTransition = async () => ({
    ok: true,
    data: {
      decision: {
        outcome: "WAIT",
        reasonCode: "TEST_WAIT",
        explanation: "No eligible Legacy Position Reducer action.",
      },
    },
  })
  const evaluate = createLatestTransitionEvaluator(dependencies)

  await evaluate({ symbol: "ARBUSDT" })

  assert.deepEqual(records.map(({ message, strategyId, symbol }) => ({
    message,
    strategyId,
    symbol,
  })), [
    {
      message: "LPR_ORDER_TRACE evaluation.started",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "ARBUSDT",
    },
    {
      message: "LPR_ORDER_TRACE evaluation.completed",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "ARBUSDT",
    },
  ], "Legacy Position Reducer logs must use the canonical strategy marker and exact market.")
})

test("does not evaluate Legacy Position Reducer while the shared engine performs a preflight", async () => {
  const dependencies = createDependencies()
  let legacyPositionReducerCalls = 0
  dependencies.evaluateLegacyPositionReducerTransition = async () => {
    legacyPositionReducerCalls += 1
    return {
      ok: true,
      data: {},
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  await evaluate({
    symbol: "DOGEUSDT",
    preflightOnly: true,
  })

  assert.equal(legacyPositionReducerCalls, 0)
})

test("keeps a durable safety pause fail-closed during shutdown recovery", async () => {
  const evaluate = createLatestTransitionEvaluator(createDependencies({
    hardPause: true,
  }))
  const result = await evaluate({
    symbol: "DOGEUSDT",
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data?.skipped, true)
  assert.equal(result.data?.reason, "PAIR_PAUSED")
})


test("passes the complete account-scoped LPR runtime dependencies to its production evaluator", async () => {
  const dependencies = createDependencies()
  const expected = {
    submitLegacyPositionReducerOrder: async () => ({ ok: true }),
    legacyPositionReducerWorkflow: { applyBuyFill: async () => ({ ok: true }) },
    legacyPositionReducerStopWorkflow: { isStopped: () => false },
    legacyPositionReducerPairs: { ARBUSDT: { enabled: true } },
    getLegacyPositionReducerMarketMetadata: () => ({
      market: {
        id: "ARBUSDT",
      },
    }),
    getAccountSnapshot: () => ({
      ok: true,
      data: {},
    }),
    getAdditionalTrackedBaseQuantity: () => "0",
    getAdditionalTrackedQuoteCashFlow: () => "0",
    pause: async () => ({ ok: true }),
    eventPublisher: {
      publish: () => ({
        ok: true,
      }),
    },
  }
  Object.assign(dependencies, expected)
  let received
  dependencies.evaluateLegacyPositionReducerTransition = async (input) => {
    received = input
    return {
      ok: true,
      data: { skipped: true },
    }
  }

  const evaluate = createLatestTransitionEvaluator(dependencies)
  const result = await evaluate({ symbol: "ARBUSDT" })

  assert.equal(result.ok, true)
  assert.equal(received.state, dependencies.state)
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(received[key], value, `The production LPR evaluator must receive the shared ${key} dependency.`)
  }
})


test("does not refresh exchange filters before Conservative strategy evaluation", async () => {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  let refreshCalls = 0
  const calls = []
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.delete(symbol)
  dependencies.state.recoveryManagedPausedMarkets.delete(symbol)
  dependencies.isStopping = () => false
  dependencies.canTrade = () => true
  dependencies.refreshRecoverySellMarketMetadata = async () => {
    refreshCalls += 1
    return { ok: true }
  }
  dependencies.strategyPolicy.evaluate = () => {
    calls.push("evaluate")
    return {
      actions: [],
      reason: "NO_ACTION",
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({ symbol })

  assert.equal(result.ok, true, "Conservative evaluation must proceed using its validated startup market filters.")
  assert.deepEqual(calls, ["evaluate"], "The strategy must evaluate without a preliminary exchange-filter refresh.")
  assert.equal(refreshCalls, 0, "Normal strategy evaluation must not call the broker for exchange filters.")
})

function createDustCompletionFailureMarketMetadata({ symbol } = {}) {
  return {
    market: {
      id: symbol,
      baseAsset: { id: "asset:DOGE" },
      quoteAsset: { id: "asset:USDT" },
    },
    tradingRules: {
      constraints: [
        {
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: {
            amount: "1",
            asset: {
              code: "DOGE",
            },
          },
        },
        {
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: {
            amount: "1",
            asset: {
              code: "DOGE",
            },
          },
        },
        {
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: {
            amount: "5",
            asset: {
              code: "USDT",
            },
          },
        },
      ],
    },
    metadataCapturedAt: 1234,
    metadataVersion: null,
  }
}

function configureDustCompletionFailureMarket({ dependencies, symbol, publishedEvents } = {}) {
  dependencies.state.completedRecoverySellSymbols = new Set([symbol])
  dependencies.state.completedRecoverySellOrdersBySymbol = new Map([
    [symbol, {
      clientOrderId: "completed-sell",
      brokerOrderId: "completed-broker-sell",
    }],
  ])
  dependencies.state.trailingBuy = new Map()
  dependencies.pairs[symbol] = {
    enabled: true,
    investmentLimit: "100",
    orderQuantity: "400",
    keepQuantity: 1,
    priceStepPercent: 0.05,
    fees: {
      makerRate: "0.001",
      takerRate: "0.001",
    },
    minProfit: 0.01,
  }
  dependencies.getCurrentMarketMetadata = () => createDustCompletionFailureMarketMetadata({ symbol })
  dependencies.eventPublisher = {
    publish: (event) => {
      publishedEvents.push(event)
      return { ok: true }
    },
    flushWrites: async () => {
      dependencies.state.recoveryDecisionFlushCount = (dependencies.state.recoveryDecisionFlushCount ?? 0) + 1
      return {
        ok: true,
        durable: true,
      }
    },
  }
}

function configureDustCompletionFailureCallbacks({
  dependencies,
  failure,
  pauses,
  publishedEvents,
} = {}) {
  dependencies.pause = async (input) => {
    pauses.push(input)
  }
  dependencies.state.recoveryCompletionCalls = 0
  dependencies.completeRecoveryCycle = async () => {
    assert.equal(dependencies.state.recoveryDecisionFlushCount, 1, "The recovery decision must be durably flushed before completion is attempted.")
    assert.equal(publishedEvents.length, 1, "The recovery decision must be published before completion is attempted.")
    dependencies.state.recoveryCompletionCalls += 1
    return {
      ok: false,
      errors: [failure],
    }
  }
  dependencies.strategyPolicy.evaluate = () => ({
    strategy: "CONSERVATIVE",
    actions: [],
    reason: "RESIDUAL_DUST",
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      reason: "MIN_NOTIONAL",
      quantity: "1.8",
      minimumQuantity: "1",
      minimumNotional: "5",
      quantityStepSize: "1",
      evaluatedQuantity: "1",
      evaluatedNotional: "0.05719",
      evaluatedPrice: "0.05719",
    },
  })
}

function configureDustCompletionFailureEvidence({
  dependencies,
  symbol,
  failure,
  pauses,
  publishedEvents,
} = {}) {
  configureDustCompletionFailureMarket({
    dependencies,
    symbol,
    publishedEvents,
  })
  configureDustCompletionFailureCallbacks({
    dependencies,
    failure,
    pauses,
    publishedEvents,
  })
}


test("forwards the original dust-completion failure and publishes exact filter evidence before pausing", async () => {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  const failure = new Error("recovery completion fact append failed")
  failure.code = "RECOVERY_COMPLETION_WRITE_FAILED"
  const pauses = []
  const publishedEvents = []
  configureDustCompletionFailureEvidence({
    dependencies,
    symbol,
    failure,
    pauses,
    publishedEvents,
  })
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({
    symbol,
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, false, "A failed durable completion must remain fail-closed.")
  assert.equal(result.errors[0], failure, "The evaluator must preserve the original completion failure identity.")
  assert.equal(pauses.length, 1, "The completion failure must produce exactly one market pause.")
  assert.equal(pauses[0].reason, "RECOVERY_CYCLE_COMPLETION_FAILED", "The existing stable pause reason must remain compatible.")
  assert.equal(pauses[0].error, failure, "The original failure must reach the durable pause callback, not only a generic reason.")
  const decisionEvent = publishedEvents.find((event) => event.name === HARVESTER_EVENT_NAMES.STRATEGY_DECISION)
  assert.ok(decisionEvent, "The no-action recovery disposition must be durably published.")
  assert.equal(decisionEvent.data.actions.length, 0)
  assert.equal(decisionEvent.data.recoveryEvidence.residualQuantity, "1.8")
  assert.equal(decisionEvent.data.recoveryEvidence.candidateQuantity, "1")
  assert.equal(decisionEvent.data.recoveryEvidence.sellableQuantity, "0")
  assert.equal(decisionEvent.data.recoveryEvidence.residualNotional, "0.102942")
  assert.equal(decisionEvent.data.recoveryEvidence.filterSnapshot.capturedAt, 1234)
  assert.equal(decisionEvent.data.recoveryEvidence.filterSnapshot.version, null)
  assert.equal(decisionEvent.data.recoveryEvidence.filterSnapshot.constraints[2].value, "5")
})


function configureResidualSellThroughState({ dependencies, symbol, price } = {}) {
  const { state } = dependencies
  state.paused.add(symbol)
  state.recoveryManagedPausedMarkets.add(symbol)
  state.completedRecoverySellSymbols = new Set([symbol])
  state.completedRecoverySellOrdersBySymbol = new Map()
  state.trailingBuy = new Map()
  state.recoveryManagedCancellationClientOrderIds = new Set()
  state.prices.set(symbol, {
    symbol,
    price,
    timestamp: 100,
  })
  state.lastBuyPrices.set(symbol, price)
  state.residualSellThroughActiveOrders = []
  state.registry.getActiveOrders = () => state.residualSellThroughActiveOrders
  state.registry.getOwnership = () => ({ strategyId: "CG_coinGrabber" })
}

function configureResidualSellThroughPortfolio({
  dependencies,
  symbol,
  activeQuantity,
  baseAssetId,
  quoteAssetId,
} = {}) {
  dependencies.getCurrentMarketMetadata = () => ({
    market: {
      id: symbol,
      baseAsset: { id: baseAssetId },
      quoteAsset: { id: quoteAssetId },
    },
  })
  const position = {
    baseQuantity: { amount: activeQuantity },
    spent: { amount: "1" },
  }
  dependencies.getPortfolio = () => ({
    value: {},
    positions: [],
    getPosition: () => position,
  })
  dependencies.getRecoveryLedger = () => ({
    value: {},
    netSellProceeds: "1.01",
    outstandingRecoveryAmount: "0",
  })
  dependencies.getAccountSnapshot = () => ({
    getFreeBalance: () => ({
      amount: "100",
    }),
    getPortfolioBaseQuantityBaseline: () => "0",
    getCommittedQuoteBalanceBaseline: () => "0",
    getCommittedBaseBalanceBaseline: () => "0",
  })
}

function configureResidualSellThroughDecision({
  dependencies,
  symbol,
  activeQuantity,
  sellQuantity,
  price,
  keepQuantity,
} = {}) {
  dependencies.pairs[symbol] = {
    enabled: true,
    investmentLimit: "100",
    orderQuantity: String(activeQuantity),
    keepQuantity,
    priceStepPercent: 0.05,
    fees: {
      makerRate: "0.001",
      takerRate: "0.001",
    },
    minProfit: 0.01,
  }
  dependencies.strategyPolicy.evaluate = ({ activeOrders = [] } = {}) => {
    const hasActiveRecoverySell = activeOrders.some((order) =>
      order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
    if (hasActiveRecoverySell) {
      return {
        actions: [],
        reason: "RECOVERY_SELL_ALREADY_ACTIVE",
        inventoryDisposition: {
          status: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
          quantity: activeQuantity,
        },
      }
    }
    return {
      strategy: "CONSERVATIVE",
      action: "PLACE_ORDERS",
      reason: "CONTINUE_SELL_THROUGH",
      actions: [{
        side: "SELL",
        type: "LIMIT_MAKER",
        price,
        quantity: sellQuantity,
        reason: "SELL_RESIDUAL_INVENTORY_ABOVE_KEEP_QUANTITY",
      }],
      inventoryDisposition: {
        status: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
        quantity: activeQuantity,
      },
    }
  }
}

function configureResidualSellThroughSubmission({
  dependencies,
  submissions,
  pauses,
  completionCalls,
  symbol,
  submitResult,
} = {}) {
  dependencies.allocateOrderCommitments = ({ actions }) => ({
    ok: true,
    data: {
      executableActions: actions,
      deferredActions: [],
    },
  })
  dependencies.submit = async ({ decision }) => {
    submissions.push(decision.actions)
    if (submitResult !== undefined) {
      return submitResult
    }
    dependencies.state.residualSellThroughActiveOrders.push({
      clientOrderId: "residual-sell-client",
      brokerOrderId: "residual-sell-broker",
      market: { id: symbol },
      side: "SELL",
      status: "OPEN",
    })
    return {
      ok: true,
      data: {
        submittedOrders: decision.actions.map(({ side, quantity }) => ({
          side,
          quantity,
        })),
      },
    }
  }
  dependencies.setShutdownRecoverySubmissionAllowed = () => {}
  dependencies.completeRecoveryCycle = async () => {
    completionCalls.count += 1
    return {
      ok: true,
      data: { eligible: true },
    }
  }
  dependencies.pause = async (input) => {
    pauses.push(input)
  }
}

function configureResidualSellThroughDependencies(input = {}) {
  const {
    dependencies,
    symbol,
    activeQuantity,
    sellQuantity,
    price,
    keepQuantity,
    baseAssetId,
    quoteAssetId,
    submitResult,
  } = input
  const submissions = []
  const pauses = []
  const completionCalls = { count: 0 }
  configureResidualSellThroughState({
    dependencies,
    symbol,
    price,
  })
  configureResidualSellThroughPortfolio({
    dependencies,
    symbol,
    activeQuantity,
    baseAssetId,
    quoteAssetId,
  })
  configureResidualSellThroughDecision({
    dependencies,
    symbol,
    activeQuantity,
    sellQuantity,
    price,
    keepQuantity,
  })
  configureResidualSellThroughSubmission({
    dependencies,
    submissions,
    pauses,
    completionCalls,
    symbol,
    submitResult,
  })
  return {
    submissions,
    pauses,
    completionCalls,
  }
}

test("submits the residual SELL on reevaluation after the recovery SELL fill without completing or pausing the cycle", async () => {
  const scenarios = [
    {
      symbol: "DOGEUSDT",
      activeQuantity: "2.8",
      sellQuantity: "1.7",
      keepQuantity: 1,
      price: "0.05719",
      baseAssetId: "asset:DOGE",
      quoteAssetId: "asset:USDT",
    },
    {
      symbol: "ZROUSDT",
      activeQuantity: "0.015",
      sellQuantity: "0.004",
      keepQuantity: 0.01,
      price: "1.092",
      baseAssetId: "asset:ZRO",
      quoteAssetId: "asset:USDT",
    },
  ]
  for (const scenario of scenarios) {
    const dependencies = createDependencies()
    const tracked = configureResidualSellThroughDependencies({
      dependencies,
      ...scenario,
    })
    const evaluate = createLatestTransitionEvaluator(dependencies)
    const result = await evaluate({
      symbol: scenario.symbol,
      shutdownRecoveryOnly: true,
    })

    assert.equal(result.ok, true, `${scenario.symbol} sell-through reevaluation must remain successful.`)
    assert.equal(tracked.submissions.length, 1, `${scenario.symbol} must submit exactly one residual SELL.`)
    assert.deepEqual(
      tracked.submissions[0].map(({ side, quantity }) => ({
        side,
        quantity,
      })),
      [{
        side: "SELL",
        quantity: scenario.sellQuantity,
      }],
      `${scenario.symbol} must submit only the exact sellable excess above keepQuantity.`,
    )
    assert.equal(result.data.submittedOrders[0].quantity, scenario.sellQuantity)
    assert.equal(tracked.completionCalls.count, 0, `${scenario.symbol} must not complete while sell-through is unresolved.`)
    assert.equal(tracked.pauses.length, 0, `${scenario.symbol} must not pause after a successful sell-through continuation.`)
    assert.equal(dependencies.state.completedRecoverySellSymbols.has(scenario.symbol), true)

    const reevaluated = await evaluate({
      symbol: scenario.symbol,
      shutdownRecoveryOnly: true,
    })
    assert.equal(reevaluated.ok, true, `${scenario.symbol} reevaluation with an active residual SELL must remain successful.`)
    assert.equal(tracked.submissions.length, 1, `${scenario.symbol} must not submit a duplicate residual SELL while the first is active.`)
    assert.equal(tracked.completionCalls.count, 0, `${scenario.symbol} must not complete before the residual SELL is filled and reconciled.`)
    assert.equal(tracked.pauses.length, 0, `${scenario.symbol} must not pause merely because its residual SELL is already active.`)
  }
})




function createResidualSellOutcomeScenarios() {
  return [
    {
      status: "UNKNOWN",
      submitResult: {
        ok: false,
        errors: [Object.assign(
          new Error("broker outcome unknown"),
          { code: "UNKNOWN_SUBMISSION_OUTCOME" },
        )],
      },
    },
    {
      status: "REJECTED",
      submitResult: {
        ok: false,
        errors: [Object.assign(
          new Error("broker rejected residual SELL"),
          { code: "BROKER_REJECTED" },
        )],
      },
    },
    {
      status: "BLOCKED",
      submitResult: {
        ok: true,
        data: {
          deferred: true,
          reason: "SUBMISSION_BLOCKED",
          submittedOrders: [],
        },
      },
    },
  ]
}

async function runResidualSellOutcomeScenario({ scenario } = {}) {
  const dependencies = createDependencies()
  const tracked = configureResidualSellThroughDependencies({
    dependencies,
    symbol: "DOGEUSDT",
    activeQuantity: "2.8",
    sellQuantity: "1.7",
    keepQuantity: 1,
    price: "0.05719",
    baseAssetId: "asset:DOGE",
    quoteAssetId: "asset:USDT",
    submitResult: scenario.submitResult,
  })
  const evaluate = createLatestTransitionEvaluator(dependencies)
  const result = await evaluate({
    symbol: "DOGEUSDT",
    shutdownRecoveryOnly: true,
  })
  return {
    dependencies,
    tracked,
    result,
  }
}

function assertResidualSellOutcomeScenario({ scenario, dependencies, tracked, result } = {}) {
  assert.equal(tracked.submissions.length, 1, "Each broker outcome must preserve one residual SELL attempt.")
  assert.equal(tracked.submissions[0][0].side, "SELL")
  assert.equal(tracked.submissions[0][0].quantity, "1.7")
  assert.equal(tracked.completionCalls.count, 0, "An unresolved broker outcome must not complete recovery.")
  assert.equal(dependencies.state.completedRecoverySellSymbols.has("DOGEUSDT"), true)
  assert.equal(tracked.submissions[0].some((action) => action.side === "BUY"), false)
  if (scenario.status === "BLOCKED") {
    assert.equal(result.ok, true)
    assert.equal(result.data.deferred, true)
    assert.equal(result.data.reason, "SUBMISSION_BLOCKED")
    return
  }
  assert.equal(result.ok, false)
  assert.equal(result.errors[0], scenario.submitResult.errors[0])
}

test("fails closed before completion or residual SELL submission when recovery evidence cannot be durably flushed", async () => {
  const dependencies = createDependencies()
  const tracked = configureResidualSellThroughDependencies({
    dependencies,
    symbol: "DOGEUSDT",
    activeQuantity: "2.8",
    sellQuantity: "1.7",
    keepQuantity: 1,
    price: "0.05719",
    baseAssetId: "asset:DOGE",
    quoteAssetId: "asset:USDT",
  })
  const failure = new Error("Journal fsync failed before recovery decision evidence was durable")
  failure.code = "RECOVERY_DECISION_EVIDENCE_FLUSH_FAILED"
  const pauses = []
  dependencies.pause = async (input) => {
    pauses.push(input)
  }
  dependencies.eventPublisher = {
    publish: () => ({ ok: true }),
    flushWrites: async () => ({
      ok: false,
      errors: [failure],
    }),
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({
    symbol: "DOGEUSDT",
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], failure)
  assert.equal(tracked.submissions.length, 0)
  assert.equal(tracked.completionCalls.count, 0)
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].reason, "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED")
  assert.equal(pauses[0].error, failure)
})
test("fails closed before dust cycle completion when recovery decision evidence cannot be durably flushed", async () => {
  const dependencies = createDependencies()
  const failure = new Error("Journal flush failed before dust completion")
  failure.code = "RECOVERY_DECISION_EVIDENCE_FLUSH_FAILED"
  const pauses = []
  const publishedEvents = []
  configureDustCompletionFailureEvidence({
    dependencies,
    symbol: "DOGEUSDT",
    failure,
    pauses,
    publishedEvents,
  })
  dependencies.eventPublisher.flushWrites = async () => ({
    ok: false,
    errors: [failure],
  })
  const evaluate = createLatestTransitionEvaluator(dependencies)

  const result = await evaluate({
    symbol: "DOGEUSDT",
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], failure)
  assert.equal(dependencies.state.recoveryCompletionCalls, 0)
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].reason, "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED")
  assert.equal(pauses[0].error, failure)
})
test("preserves unknown, rejected, and blocked residual SELL outcomes without completing recovery or placing a BUY", async () => {
  for (const scenario of createResidualSellOutcomeScenarios()) {
    const outcome = await runResidualSellOutcomeScenario({ scenario })
    assertResidualSellOutcomeScenario({
      scenario,
      ...outcome,
    })
  }
})


function enableRecoveryMetadataEvaluation(dependencies) {
  const symbol = "DOGEUSDT"
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.delete(symbol)
  dependencies.state.recoveryManagedPausedMarkets.delete(symbol)
  dependencies.isStopping = () => false
  dependencies.canTrade = () => true
  dependencies.getPortfolio = () => ({
    value: {},
    positions: [{
      market: { id: "DOGEUSDT" },
      strategyId: StrategyId.COIN_GRABBER,
      totalBaseQuantity: { amount: "0.5" },
    }],
  })
  dependencies.getRecoveryLedger = () => ({
    value: {},
    outstandingRecoveryAmount: "10",
  })
  dependencies.pause = async () => ({ ok: true })
}

test("does not refresh startup filters by elapsed time before recovery SELL and dust evaluation", async () => {
  const dependencies = createDependencies()
  enableRecoveryMetadataEvaluation(dependencies)
  dependencies.getCurrentMarketMetadata = () => ({
    market: {
      id: "DOGEUSDT",
      symbol: "DOGEUSDT",
    },
    metadataCapturedAt: 1,
  })
  let refreshCalls = 0
  dependencies.ensureFreshMarketMetadata = async () => {
    refreshCalls += 1
    throw new Error("time-based metadata refresh must not run")
  }
  let policyEvaluated = false
  dependencies.strategyPolicy.evaluate = () => {
    policyEvaluated = true
    return {
      actions: [],
      reason: "NO_ACTION",
    }
  }

  const evaluate = createLatestTransitionEvaluator(dependencies)
  const result = await evaluate({ symbol: "DOGEUSDT" })

  assert.equal(result.ok, true)
  assert.equal(refreshCalls, 0, "An old metadata capture must not cause a broker request before recovery SELL/dust planning.")
  assert.equal(policyEvaluated, true, "Recovery policy must use the startup snapshot without an elapsed-time freshness gate.")
})


function configureGcEvaluationGates({ dependencies, symbol } = {}) {
  dependencies.state.shutdownBuyGate = false
  dependencies.state.paused.delete(symbol)
  dependencies.state.recoveryManagedPausedMarkets.delete(symbol)
  dependencies.isStopping = () => false
  dependencies.canTrade = () => true
  dependencies.pairs = {}
}

function configureGcOwnedOrders({ dependencies } = {}) {
  const gcOrder = {
    clientOrderId: "gc-sell-1",
    brokerOrderId: "gc-broker-1",
    side: "SELL",
    remainingQuantity: { amount: "0.5" },
    limitPrice: { amount: "12" },
    value: "GC order",
  }
  const cgOrder = {
    clientOrderId: "cg-buy-1",
    brokerOrderId: "cg-broker-1",
    value: "CG order",
  }
  dependencies.state.registry.getActiveOrders = () => [gcOrder, cgOrder]
  dependencies.state.registry.getOwnership = ({ clientOrderId }) => ({
    strategyId: clientOrderId === "gc-sell-1"
      ? StrategyId.COIN_GRABBER_AGGRESSIVE
      : StrategyId.COIN_GRABBER,
    ...(clientOrderId === "gc-sell-1" ? {
      purpose: "GRID_SELL",
      inventoryLotId: "buy-fill-1",
    } : {}),
  })
  return gcOrder
}

function createGcEvaluationDependencies() {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  configureGcEvaluationGates({
    dependencies,
    symbol,
  })
  const aggressivePair = {
    enabled: true,
    feeRate: "0.001",
  }
  dependencies.aggressivePairs = {
    [symbol]: aggressivePair,
  }
  const gcOrder = configureGcOwnedOrders({
    dependencies,
  })
  const gridState = createAggressiveGridRuntimeState({
    gridDepth: 3,
  })
  const inventoryBasisLedger = {
    marketId: symbol,
  }
  dependencies.getAggressiveGridState = () => gridState
  dependencies.getAggressiveInventoryBasisLedger = () => inventoryBasisLedger
  let receivedInput
  let conservativeCalls = 0
  dependencies.evaluateAggressiveStrategy = (input) => {
    receivedInput = input
    return {
      action: "NO_ACTION",
      blockers: [],
      reason: "GC evaluator test",
    }
  }
  dependencies.strategyPolicy.evaluate = () => {
    conservativeCalls += 1
    return {
      actions: [],
      reason: "SHOULD_NOT_RUN",
    }
  }
  return {
    dependencies,
    symbol,
    aggressivePair,
    gridState,
    inventoryBasisLedger,
    gcOrder,
    getReceivedInput: () => receivedInput,
    getConservativeCalls: () => conservativeCalls,
  }
}

test("routes GC symbols through an isolated evaluator with GC-owned orders and account grid state", async () => {
  const fixture = createGcEvaluationDependencies()
  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })
  const receivedInput = fixture.getReceivedInput()
  assert.equal(result.ok, true)
  assert.equal(result.data.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE)
  assert.equal(receivedInput.pairConfig, fixture.aggressivePair)
  assert.equal(receivedInput.gridState, fixture.gridState)
  assert.equal(receivedInput.inventoryBasisLedger, fixture.inventoryBasisLedger)
  assert.deepEqual(receivedInput.activeOrders, [fixture.gcOrder])
  assert.deepEqual(receivedInput.activeSellOrders, [{
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
    remainingQuantity: fixture.gcOrder.remainingQuantity,
    limitPrice: fixture.gcOrder.limitPrice,
  }], "The production evaluator must pass canonical remaining quantity and limit price into GC coverage policy.")
  assert.equal(receivedInput.marketId, fixture.symbol)
  assert.equal(fixture.getConservativeCalls(), 0)
})

test("keeps GC shutdown recovery evaluation available behind the normal BUY shutdown gate", async () => {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  dependencies.aggressivePairs = {
    [symbol]: {
      enabled: true,
      feeRate: "0.001",
    },
  }
  dependencies.pairs = {}
  dependencies.state.shutdownBuyGate = true
  dependencies.isStopping = () => true
  dependencies.canTrade = () => false
  const gridState = enterAggressiveGridRecovery({
    state: createAggressiveGridRuntimeState({
      gridDepth: 3,
    }),
  })
  dependencies.getAggressiveGridState = () => gridState
  let receivedInput
  dependencies.evaluateAggressiveStrategy = (input) => {
    receivedInput = input
    return {
      action: "NO_ACTION",
      blockers: [],
    }
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)
  const result = await evaluate({
    symbol,
    shutdownRecoveryOnly: true,
  })
  assert.equal(result.ok, true)
  assert.equal(receivedInput.shutdownRecoveryOnly, true)
  assert.equal(receivedInput.currentMode, "RECOVERY")
})

test("keeps GC SELL coverage active while shutdown closes new BUY admission", async () => {
  const { fixture, submissions } = createGridBuySubmissionFixture()
  fixture.dependencies.state.shutdownBuyGate = true
  fixture.dependencies.isStopping = () => true
  fixture.dependencies.canTrade = () => false
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    sellPlans: [{
      buyFillId: "buy-fill-shutdown",
      price: "101",
      quantity: "0.5",
    }],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
  })

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.ok, true,
    "GC shutdown recovery must continue evaluating existing SELL coverage.")
  assert.equal(submissions.length, 1,
    "Shutdown must suppress every new GC BUY submission while allowing SELL coverage.")
  assert.equal(submissions[0].decision.actions[0].side, "SELL",
    "The only permitted GC order during shutdown recovery is SELL.")
  assert.equal(result.data.decision.buyPlans.length, 0,
    "The executed GC decision must not retain suppressed BUY plans.")
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_SHUTDOWN_BUY_ADMISSION_CLOSED"),
    "The result must explain why new GC BUY admission is closed.")
})

test("suppresses GC BUY plans during operator BUY pause without blocking originating-lot SELLs", async () => {
  const { fixture, submissions } = createGridBuySubmissionFixture()
  fixture.dependencies.state.operatorBuyPausedMarkets = new Set([fixture.symbol])
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    sellPlans: [{
      buyFillId: "buy-fill-operator-pause",
      price: "101",
      quantity: "0.5",
    }],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
  })

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true,
    "An operator BUY pause must not disable GC management of existing inventory.")
  assert.equal(submissions.length, 1,
    "Operator BUY pause must prevent new GC BUY submission.")
  assert.equal(submissions[0].decision.actions[0].side, "SELL",
    "GC must continue submitting originating-lot SELL coverage while BUYs are paused.")
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_OPERATOR_BUY_ADMISSION_CLOSED"),
    "The result must identify the operator BUY pause.")
})

function configureAggressiveStopEvaluationFixture({ fixture } = {}) {
  fixture.dependencies.isAggressiveMarketStopped = () => true
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    sellPlans: [{
      buyFillId: "buy-fill-gc-stop",
      price: "101",
      quantity: "0.5",
    }],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
  })
}

function assertAggressiveStopEvaluationResult({ result, submissions } = {}) {
  assert.equal(result.ok, true,
    "An independent GC STOP must leave existing per-lot SELL management operational.")
  assert.equal(submissions.length, 1,
    "The GC STOP latch must prevent all new GC BUY submissions.")
  assert.equal(submissions[0].decision.actions[0].side, "SELL",
    "Only the originating-lot SELL may be submitted while GC is stopped.")
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_STOP_BUY_ADMISSION_CLOSED"),
    "The result must expose the independent GC STOP admission blocker.")
}

test("suppresses GC BUY plans after an independent GC STOP latch while preserving SELL coverage", async () => {
  const { fixture, submissions } = createGridBuySubmissionFixture()
  configureAggressiveStopEvaluationFixture({ fixture })
  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })
  assertAggressiveStopEvaluationResult({
    result,
    submissions,
  })
})

function createReconciledEmptyAggressiveGridState() {
  return reconcileAggressiveGridRuntimeState({
    state: createAggressiveGridRuntimeState({ gridDepth: 3 }),
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [],
    },
  })
}

test("persists the GC RECOVERY transition so later evaluations cannot return to GRID", async () => {
  const fixture = createGcEvaluationDependencies()
  let gridState = captureAggressiveGridAnchor({
    state: createReconciledEmptyAggressiveGridState(),
    gridAnchorPrice: "100",
  })
  const receivedModes = []
  let transitionCount = 0
  fixture.dependencies.getAggressiveGridState = () => gridState
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => undefined,
  })
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.transitionAggressiveGridState = async ({
    marketId,
    gridDepth,
    transition,
  }) => {
    assert.equal(marketId, fixture.symbol,
      "Recovery mode must be persisted against the exact GC market.")
    assert.equal(gridDepth, 3,
      "Recovery transition must preserve the existing grid depth.")
    transitionCount += 1
    gridState = transition(gridState)
    return gridState
  }
  fixture.dependencies.evaluateAggressiveStrategy = (input) => {
    receivedModes.push(input.currentMode)
    return {
      action: "NO_ACTION",
      mode: "RECOVERY",
      blockers: ["AGGRESSIVE_RECOVERY_SELL_EXECUTION_NOT_IMPLEMENTED"],
      buyPlans: [],
      sellPlans: [],
      recoverySellPlan: {
        price: "100",
        quantity: "1",
      },
    }
  }

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true,
    "A valid RECOVERY decision must be returned after its mode transition is persisted.")
  assert.equal(transitionCount, 1,
    "Crossing the threshold must atomically persist RECOVERY exactly once.")
  assert.equal(gridState.mode, "RECOVERY",
    "The account grid state must retain the sticky RECOVERY mode.")
  assert.deepEqual(receivedModes, ["GRID", "RECOVERY"],
    "The strategy must be re-evaluated against persisted RECOVERY mode before any submission.")
})

test("rejects GC execution routes that overlap Conservative or Legacy Position Reducer", async () => {
  const dependencies = createDependencies()
  const symbol = "DOGEUSDT"
  dependencies.aggressivePairs = {
    [symbol]: {
      enabled: true,
    },
  }
  dependencies.pairs = {
    [symbol]: {
      enabled: true,
    },
  }
  const evaluate = createLatestTransitionEvaluator(dependencies)
  const result = await evaluate({
    symbol,
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /cannot overlap Conservative or Legacy Position Reducer/)
})


test("initializes a fresh in-process GC grid from empty reconciled state and captures one market-price anchor", async () => {
  const fixture = createGcEvaluationDependencies()
  const transitions = []
  fixture.aggressivePair.gridDepth = 3
  fixture.dependencies.getAggressiveGridState = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => undefined,
  })
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.transitionAggressiveGridState = async ({
    marketId,
    gridDepth,
    transition,
  }) => {
    assert.equal(marketId, fixture.symbol)
    let state = transitions.at(-1) ?? createAggressiveGridRuntimeState({ gridDepth })
    state = transition(state)
    transitions.push(state)
    return state
  }

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true, "A genuinely fresh empty GC market must be initialized before planning.")
  assert.equal(transitions.length, 1,
    "Reconciliation and anchor capture must be one atomic account-state transition.")
  assert.equal(transitions[0].reservationStateComplete, true,
    "A new in-process state has no prior BUY reservations or active lots to recover.")
  assert.equal(transitions[0].gridAnchorPrice, "100",
    "The first validated market price becomes the fixed anchor for this grid cycle.")
  assert.equal(fixture.getReceivedInput().gridState, transitions[0],
    "The strategy evaluator must receive the reconciled and anchored state.")
})


test("does not initialize missing GC grid state while any market order remains active", async () => {
  const fixture = createGcEvaluationDependencies()
  let transitionCalls = 0
  fixture.dependencies.getAggressiveGridState = () => undefined
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => undefined,
  })
  fixture.dependencies.transitionAggressiveGridState = async () => {
    transitionCalls += 1
    throw new Error("An active market order must prevent fresh-state initialization.")
  }

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true)
  assert.equal(transitionCalls, 0, "Existing orders must never be adopted into a new empty GC grid.")
  assert.equal(fixture.getReceivedInput().gridState, undefined,
    "Missing state with active orders must remain unreconciled and fail closed in the planner.")
})

test("does not initialize missing GC grid state while GC inventory remains active", async () => {
  const fixture = createGcEvaluationDependencies()
  let transitionCalls = 0
  fixture.dependencies.getAggressiveGridState = () => undefined
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => ({
      baseQuantity: {
        amount: "0.25",
      },
    }),
  })
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.transitionAggressiveGridState = async () => {
    transitionCalls += 1
    throw new Error("Active GC inventory must prevent fresh-state initialization.")
  }

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true)
  assert.equal(transitionCalls, 0, "Existing inventory must never be discarded by fresh-state initialization.")
  assert.equal(fixture.getReceivedInput().gridState, undefined)
})


test("serializes concurrent first GC evaluations into one anchored grid state", async () => {
  const fixture = createGcEvaluationDependencies()
  const transitions = []
  const receivedInputs = []
  fixture.aggressivePair.gridDepth = 3
  fixture.dependencies.getAggressiveGridState = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => undefined,
  })
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.evaluateAggressiveStrategy = (input) => {
    receivedInputs.push(input)
    return {
      action: "NO_ACTION",
      blockers: [],
    }
  }
  fixture.dependencies.transitionAggressiveGridState = async ({
    marketId,
    gridDepth,
    transition,
  }) => {
    assert.equal(marketId, fixture.symbol)
    const state = transitions.at(-1) ?? createAggressiveGridRuntimeState({ gridDepth })
    const nextState = transition(state)
    transitions.push(nextState)
    return nextState
  }

  const evaluate = createLatestTransitionEvaluator(fixture.dependencies)
  const results = await Promise.all([
    evaluate({ symbol: fixture.symbol }),
    evaluate({ symbol: fixture.symbol }),
  ])

  assert.deepEqual(results.map((result) => result.ok), [true, true])
  assert.equal(transitions.length, 2,
    "Each evaluation must make one atomic transition; the second must reuse the first anchor.")
  assert.equal(transitions[0], transitions[1],
    "Concurrent evaluations must observe the same immutable anchored state.")
  assert.equal(transitions[0].gridAnchorPrice, "100")
  assert.deepEqual(receivedInputs.map((input) => input.gridState), [transitions[0], transitions[0]])
})


test("logs Legacy Position Reducer failures returned by the evaluator and errors thrown during evaluation", async () => {
  const records = []
  const legacyPositionReducerLogger = {
    debug: () => {},
    error: (record) => records.push(record),
  }
  const returnedError = new Error("Legacy Position Reducer evaluator returned a failure.")
  const returnedFailureDependencies = createDependencies()
  returnedFailureDependencies.legacyPositionReducerPairs = {
    ARBUSDT: {
      enabled: true,
    },
  }
  returnedFailureDependencies.legacyPositionReducerLogger = legacyPositionReducerLogger
  returnedFailureDependencies.evaluateLegacyPositionReducerTransition = async () => ({
    ok: false,
    errors: [returnedError],
  })

  const returnedFailure = await createLatestTransitionEvaluator(returnedFailureDependencies)({
    symbol: "ARBUSDT",
  })

  assert.equal(returnedFailure.ok, false)
  assert.deepEqual(records.at(-1).error, {
    name: "Error",
    code: undefined,
  })

  const thrownError = new Error("Legacy Position Reducer evaluator threw.")
  const thrownFailureDependencies = createDependencies()
  thrownFailureDependencies.legacyPositionReducerPairs = {
    ARBUSDT: {
      enabled: true,
    },
  }
  thrownFailureDependencies.legacyPositionReducerLogger = legacyPositionReducerLogger
  thrownFailureDependencies.evaluateLegacyPositionReducerTransition = async () => {
    throw thrownError
  }

  const thrownFailure = await createLatestTransitionEvaluator(thrownFailureDependencies)({
    symbol: "ARBUSDT",
  })

  assert.equal(thrownFailure.ok, false)
  assert.deepEqual(records.at(-1).error, {
    name: "Error",
    code: undefined,
  })
  assert.deepEqual(records.map(({ message }) => message), [
    "LPR_ORDER_TRACE evaluation.failed",
    "LPR_ORDER_TRACE evaluation.failed",
  ])
})


function createGridBuySubmissionFixture() {
  const fixture = createGcEvaluationDependencies()
  const marketId = fixture.dependencies.getCurrentMarketMetadata({
    symbol: fixture.symbol,
  }).market.id
  let gridState = reconcileAggressiveGridRuntimeState({
    state: createAggressiveGridRuntimeState({ gridDepth: 3 }),
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [],
    },
  })
  gridState = captureAggressiveGridAnchor({
    state: gridState,
    gridAnchorPrice: "100",
  })
  const submissions = []
  fixture.aggressivePair.gridDepth = 3
  fixture.dependencies.getAggressiveGridState = () => gridState
  fixture.dependencies.getAggressiveInventoryBasisLedger = () => undefined
  fixture.dependencies.getPortfolio = () => ({
    getPosition: () => undefined,
  })
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.transitionAggressiveGridState = async ({
    marketId: transitionMarketId,
    gridDepth,
    transition,
  }) => {
    assert.equal(transitionMarketId, marketId)
    assert.equal(gridDepth, 3)
    gridState = transition(gridState)
    return gridState
  }
  const submit = async ({ decision, marketMetadata }) => {
    submissions.push({
      decision,
      marketMetadata,
    })
    return {
      ok: true,
      data: {
        submittedOrders: decision.actions.map((action) => ({
          clientOrderId: action.clientOrderId,
          brokerOrderId: "gc-broker-order-1",
        })),
      },
    }
  }
  submit.isCurrentProcessClientOrderId = () => true
  fixture.dependencies.submit = submit
  return {
    fixture,
    marketId,
    submissions,
    getGridState: () => gridState,
  }
}

test("reserves each GC grid BUY level before submitting its explicit canonical order intent", async () => {
  const { fixture, marketId, submissions, getGridState } = createGridBuySubmissionFixture()
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
    sellPlans: [],
    recoverySellPlan: null,
  })

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true)
  assert.equal(submissions.length, 1)
  assert.equal(submissions[0].marketMetadata.market.id, marketId)
  const [action] = submissions[0].decision.actions
  assert.equal(action.side, "BUY")
  assert.equal(action.type, "LIMIT")
  assert.equal(action.price, "99")
  assert.equal(action.quantity, "1")
  assert.equal(action.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE)
  assert.equal(action.positionId, `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${marketId}`)
  assert.equal(action.purpose, "GRID_BUY")
  assert.match(action.clientOrderId, /^[0-9a-f]{32}$/)
  assert.equal(getGridState().buyReservations[0].reservationId, action.clientOrderId)
  assert.equal(getGridState().buyReservations[0].status, "SUBMITTED")
  assert.equal(getGridState().buyReservations[0].brokerOrderId, "gc-broker-order-1")
  assert.equal(result.data.decision.action, "BUY")
})


test("submits originating-lot GRID SELL orders before additional GC grid BUYs", async () => {
  const { fixture, submissions } = createGridBuySubmissionFixture()
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    sellPlans: [{
      buyFillId: "buy-fill-1",
      price: "101",
      quantity: "0.5",
      requiredNetProceeds: "50.5",
    }],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
    recoverySellPlan: null,
  })

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(submissions.length, 2)
  assert.equal(submissions[0].decision.actions[0].side, "SELL")
  assert.equal(submissions[0].decision.actions[0].purpose, "GRID_SELL")
  assert.equal(submissions[0].decision.actions[0].inventoryLotId, "buy-fill-1")
  assert.equal(submissions[1].decision.actions[0].side, "BUY")
  assert.equal(submissions[1].decision.actions[0].purpose, "GRID_BUY")
  assert.deepEqual(result.data.submittedOrders.map((order) => order.brokerOrderId), [
    "gc-broker-order-1",
    "gc-broker-order-1",
  ])
  assert.equal(result.data.decision.action, "BUY")
  assert.deepEqual(result.data.decision.actions.map((action) => action.side), ["SELL", "BUY"])
})

test("does not submit additional GC grid BUYs when the originating-lot SELL is deferred", async () => {
  const { fixture, submissions } = createGridBuySubmissionFixture()
  fixture.dependencies.state.registry.getActiveOrders = () => []
  fixture.dependencies.evaluateAggressiveStrategy = () => ({
    action: "NO_ACTION",
    blockers: [],
    sellPlans: [{
      buyFillId: "buy-fill-1",
      price: "101",
      quantity: "0.5",
      requiredNetProceeds: "50.5",
    }],
    buyPlans: [{
      level: 1,
      price: "99",
      quantity: "1",
      quoteCommitment: "99.099",
    }],
  })
  const submit = async ({ decision }) => {
    submissions.push({ decision })
    return {
      ok: true,
      data: {
        deferred: true,
        submittedOrders: [],
      },
    }
  }
  fixture.dependencies.submit = submit

  const result = await createLatestTransitionEvaluator(fixture.dependencies)({
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true)
  assert.equal(submissions.length, 1)
  assert.equal(submissions[0].decision.actions[0].side, "SELL")
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.decision.action, "NO_ACTION")
  assert.ok(result.data.decision.blockers.includes("AGGRESSIVE_GRID_SELL_SUBMISSION_DEFERRED"))
})
