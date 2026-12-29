import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEngineSubmissionContext,
  createLegacyPositionReducerOrderValidationFailureHandler,
  createLegacyPositionReducerStopAdmissionCallbacks,
  createMarketVolatilityRuntime,
  createRecoverySellerStopAdmissionCallbacks,
  createSerializedTransitionQueue,
} from "./create-engine-runtime-context.js"
import { Asset, Market, Money, Quantity, TradingRules } from "@coinzilla/entities"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../../domain/external-orders-policy.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../legacy-position-reducer/index.js"

nodeTest("enables volatility protection only when market data capability is injected", () => {
  const runtime = createMarketVolatilityRuntime({
    dependencies: {
      getVolatilityData: () => ({ ok: true }),
    },
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
      DOGEUSDT: {
        enabled: false,
      },
    },
  })
  assert.equal(runtime.volatilityProtectionEnabled, true, "The injected volatility-data capability enables the feature.")
  assert.equal(runtime.isVolatilityProtectionEnabledForSymbol("ADAUSDT"), true, "Configured enabled markets must be eligible.")
  assert.equal(runtime.isVolatilityProtectionEnabledForSymbol("DOGEUSDT"), false, "Disabled markets must not be eligible.")
})

nodeTest("uses the LPR pair external-order policy for LPR-only markets", () => {
  const context = createConservativeEngineBaseContext({
    dependencies: {
      appConfig: {
        strategies: {
          [StrategyId.COIN_GRABBER]: {
            settings: {},
            pairs: {},
          },
        },
      },
      legacyPositionReducerPairs: {
        ADAUSDT: {
          enabled: true,
          externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.BLOCK,
        },
      },
      getMarketMetadata: async () => undefined,
      hasUnownedOpenOrdersForSymbol: ({ symbol }) => symbol === "ADAUSDT",
      initialState: {},
    },
  })

  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "ADAUSDT",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    true,
    "An explicit LPR BLOCK policy must detect unowned orders even when the Conservative strategy has no route for the market.",
  )
  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "ADAUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    }),
    false,
    "The absence of a Conservative route must not inherit an unrelated LPR policy.",
  )
})

nodeTest("preserves the shared-market policy fallback and explicit LPR policy overrides", () => {
  const context = createConservativeEngineBaseContext({
    dependencies: {
      appConfig: {
        strategies: {
          [StrategyId.COIN_GRABBER]: {
            settings: {},
            pairs: {
              ADAUSDT: {
                enabled: true,
                externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
              },
              DOGEUSDT: {
                enabled: true,
                externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.BLOCK,
              },
            },
          },
        },
      },
      legacyPositionReducerPairs: {
        ADAUSDT: {
          enabled: true,
        },
        DOGEUSDT: {
          enabled: true,
          externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
        },
      },
      getMarketMetadata: async () => undefined,
      hasUnownedOpenOrdersForSymbol: () => true,
      initialState: {},
    },
  })

  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "ADAUSDT",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    false,
    "When LPR omits the optional policy, preserve the shared-market policy; the current ADA configuration inherits IGNORE.",
  )
  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "DOGEUSDT",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    false,
    "An explicit LPR IGNORE policy must take precedence over another strategy's BLOCK policy.",
  )
  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "DOGEUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    }),
    true,
    "The LPR override must not weaken the Conservative strategy's own BLOCK policy.",
  )
})

nodeTest("applies the Grid strategy external-order policy from its own configured market map", () => {
  const context = createConservativeEngineBaseContext({
    dependencies: {
      appConfig: {
        strategies: {
          [StrategyId.COIN_GRABBER]: {
            settings: {},
            pairs: {},
          },
          [StrategyId.GRID]: {
            pairs: {
              ADAUSDT: {
                enabled: true,
                externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.BLOCK,
              },
            },
          },
        },
      },
      getMarketMetadata: async () => undefined,
      hasUnownedOpenOrdersForSymbol: () => true,
      initialState: {},
    },
  })

  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "ADAUSDT",
      strategyId: StrategyId.GRID,
    }),
    true,
    "The Grid strategy's explicit BLOCK policy must apply to its configured shared market.",
  )
  assert.equal(
    context.hasBlockingOpenOrdersForSymbol({
      symbol: "ADAUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    }),
    false,
    "A Grid-specific policy must not leak into Conservative admission.",
  )
})

nodeTest("serializes concurrent transition tasks and continues after a rejected task", async () => {
  const runTransition = createSerializedTransitionQueue()
  const calls = []
  let releaseFirst
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve
  })
  const first = runTransition({
    task: async () => {
      calls.push("first:start")
      await firstGate
      calls.push("first:end")
      throw new Error("Expected first transition failure")
    },
  })
  const second = runTransition({
    task: async () => {
      calls.push("second")
      return { ok: true }
    },
  })
  await Promise.resolve()
  assert.deepEqual(calls, ["first:start"], "A later transition must wait for the active transition.")
  releaseFirst()
  await assert.rejects(first, /Expected first transition failure/)
  const secondResult = await second
  assert.equal(secondResult.ok, true, "A rejected transition must not poison the queue.")
  assert.deepEqual(calls, ["first:start", "first:end", "second"], "Queued work must continue in submission order.")
})


nodeTest("fails invalid cancellation eligibility closed and honors pauseOnFailure", async () => {
  const failures = []
  const pauses = []
  const context = {
    dependencies: {
      broker: {
        getOrder: async () => ({ ok: true }),
        getFills: async () => ({
          ok: true,
          data: [],
        }),
        cancelOrder: async () => ({ ok: true }),
      },
      eventPublisher: {
        publish: () => ({ ok: true }),
      },
      logger: {},
    },
    state: {},
    pause: async (input) => pauses.push(input),
  }

  createConservativeEngineCancellationContext({ context })
  context.publishOrderCancelFailed = (input) => failures.push(input)
  context.pause = async (input) => pauses.push(input)

  const invalidOrder = { status: "FILLED" }
  const pausedResult = await context.ensureCancellationEligible({
    symbol: "ADAUSDT",
    order: invalidOrder,
    reason: "INVALID_CANCELLATION_REQUEST",
  })
  assert.equal(pausedResult.ok, false)
  assert.equal(failures[0].outcome, "INVALID_CANCELLATION_REQUEST")
  assert.equal(pauses.length, 1)

  const unpausedResult = await context.ensureCancellationEligible({
    symbol: "ADAUSDT",
    order: invalidOrder,
    reason: "INVALID_CANCELLATION_REQUEST",
    pauseOnFailure: false,
  })
  assert.equal(unpausedResult.ok, false)
  assert.equal(pauses.length, 1, "Explicit pauseOnFailure:false must not add a second market pause.")
})

nodeTest("exposes canonical LPR STOP admission callbacks and maps historical callbacks at the compatibility boundary", () => {
  const stopWorkflow = {
    isBuyAdmissionBlocked: () => true,
    isSellAdmissionBlocked: () => false,
  }
  const canonical = createLegacyPositionReducerStopAdmissionCallbacks({
    dependencies: {
      legacyPositionReducerStopWorkflow: stopWorkflow,
    },
  })
  const historical = createRecoverySellerStopAdmissionCallbacks({
    dependencies: {
      recoverySellerStopWorkflow: stopWorkflow,
    },
  })

  assert.equal(canonical.isLegacyPositionReducerBuyAdmissionBlocked(), true)
  assert.equal(canonical.isLegacyPositionReducerSellAdmissionBlocked(), false)
  assert.equal(historical.isLegacyPositionReducerBuyAdmissionBlocked(), true)
  assert.equal(historical.isLegacyPositionReducerSellAdmissionBlocked(), false)
})

function createLprMarketMetadata() {
  const baseAsset = new Asset({
    id: "ada",
    code: "ADA",
  })
  const quoteAsset = new Asset({
    id: "usdt",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset,
  })
  const tradingRules = new TradingRules({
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
  })

  return {
    market,
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
    tradingRules,
  }
}

function createLprExecutionCallbacks() {
  return {
    onPendingOrder: async () => ({ ok: true }),
    onAcknowledgedOrder: async () => ({ ok: true }),
    onSubmissionFailure: async () => ({ ok: true }),
    onSubmissionDeferred: async () => ({ ok: true }),
    onOrderValidationFailure: async () => ({ ok: true }),
  }
}

function createLprBroker(brokerCalls) {
  return {
    providerInstanceId: "test-provider",
    providerType: "binance",
    accountId: "test-account",
    placeOrder: async () => {
      brokerCalls.push("placeOrder")
      return {
        ok: true,
        data: {},
      }
    },
  }
}

function createLprEventPublisher() {
  return {
    publish: () => ({ ok: true }),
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

function createLprSubmissionDependencies({ stopWorkflow, reservationError, brokerCalls }) {
  return {
    legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
    legacyPositionReducerSubmissionPolicy: {
      isRecoverySell: ({ order, purpose }) => order?.side === "SELL" && purpose === "RECOVERY_SELL",
      getStopAdmissionBlocker: () => null,
      getShutdownSubmissionBlocker: () => null,
    },
    createLegacyPositionReducerOrderSubmitter,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    legacyPositionReducerWorkflow: {
      getExecutionCallbacks: createLprExecutionCallbacks,
      reserveSellCycle: async () => ({
        ok: false,
        errors: [reservationError],
      }),
    },
    onLegacyPositionReducerSellReserved: async () => ({
      ok: false,
      errors: [reservationError],
    }),
    broker: createLprBroker(brokerCalls),
    onOperationalStateSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onOperationalStateSubmissionOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    requireOperationalStateSubmissionDurability: true,
    getPortfolio: () => ({}),
    getRecoveryLedger: () => ({}),
    canTrade: () => true,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    hasUnownedOpenOrdersForSymbol: () => false,
    getAccountSafetyBlocker: () => undefined,
    eventPublisher: createLprEventPublisher(),
    logger: {},
  }
}

function createLprSubmissionState() {
  return {
    prices: new Map(),
    books: new Map(),
    paused: new Set(),
    durablePausedMarkets: new Set(),
    operatorPausedMarkets: new Set(),
    operatorBuyPausedMarkets: new Set(),
    operatorAllBuysPaused: false,
    volatilityProtection: new Map(),
    shutdownBuyGate: false,
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    deferredEvaluations: new Set(),
  }
}

function createLegacyPositionReducerSubmissionContextFixture() {
  const marketMetadata = createLprMarketMetadata()
  const stopWorkflow = {
    latch: async () => ({
      ok: true,
      data: { durable: true },
    }),
  }
  const reservationError = new Error("LPR cycle reservation was not durably acknowledged")
  const brokerCalls = []
  const dependencies = createLprSubmissionDependencies({
    stopWorkflow,
    reservationError,
    brokerCalls,
  })
  const state = createLprSubmissionState()
  // The post-only submission gate requires fresh market price and book evidence.
  // Seed both so this test reaches the durable SELL reservation failure path.
  state.prices.set("ADAUSDT", { timestamp: 1 })
  state.books.set("ADAUSDT", { timestamp: 1 })
  const context = {
    dependencies,
    state,
    pairs: { ADAUSDT: { enabled: true } },
    isVolatilityProtectionEnabledForSymbol: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    pause: async () => ({ ok: true }),
    publishDurableIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    reconcileFilledAcknowledgement: async () => ({ ok: true }),
    logger: {},
    getCurrentMarketMetadata: () => marketMetadata,
    refreshMarketMetadata: async () => ({ ok: true }),
  }

  return {
    context,
    marketMetadata,
    stopWorkflow,
    reservationError,
    brokerCalls,
  }
}

nodeTest("rejects LPR submission composition without the injected strategy submission policy", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  fixture.context.dependencies.legacyPositionReducerSubmissionPolicy = undefined

  assert.throws(
    () => createConservativeEngineSubmissionContext({
      context: fixture.context,
      isPostOnlyOrderCrossing: () => false,
      latchLegacyPositionReducerSubmissionFailure: async () => ({
        ok: true,
        data: { durable: true },
      }),
    }),
    /must inject the public Legacy Position Reducer submission policy/,
    "LPR order submission must not compose without its strategy-owned admission policy.",
  )
})

nodeTest("rejects LPR submission composition without a durable STOP workflow", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  fixture.context.dependencies.legacyPositionReducerStopWorkflow = {}

  assert.throws(
    () => createConservativeEngineSubmissionContext({
      context: fixture.context,
      isPostOnlyOrderCrossing: () => false,
      latchLegacyPositionReducerSubmissionFailure: async () => ({
        ok: true,
        data: { durable: true },
      }),
    }),
    /requires the durable STOP workflow/,
    "LPR order submission must not compose without a durable STOP workflow.",
  )
})

nodeTest("rejects LPR submission composition without a durable STOP failure handler", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()

  assert.throws(
    () => createConservativeEngineSubmissionContext({
      context: fixture.context,
      isPostOnlyOrderCrossing: () => false,
    }),
    /requires the durable STOP failure handler/,
    "LPR order submission must not compose without its durable STOP failure handler.",
  )
})

nodeTest("passes the Harvester EventPublisher into the production LPR submitter", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const submitterOptions = []
  fixture.context.dependencies.createLegacyPositionReducerOrderSubmitter = (options) => {
    submitterOptions.push(options)
    return async () => ({ ok: true })
  }

  createConservativeEngineSubmissionContext({
    context: fixture.context,
    isPostOnlyOrderCrossing: () => false,
    latchLegacyPositionReducerSubmissionFailure: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  assert.equal(submitterOptions.length, 1,
    "The production LPR submission context must compose exactly one strategy submitter.")
  assert.equal(submitterOptions[0].eventPublisher, fixture.context.dependencies.eventPublisher,
    "The production LPR submitter must receive the same Harvester EventPublisher used by the process.")
})

nodeTest("composes the durable LPR submitter and latches the supplied STOP workflow when SELL reservation fails", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const latched = []
  createConservativeEngineSubmissionContext({
    context: fixture.context,
    isPostOnlyOrderCrossing: () => false,
    latchLegacyPositionReducerSubmissionFailure: async (input) => {
      latched.push(input)
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  assert.equal(typeof fixture.context.submitLegacyPositionReducerOrder, "function")
  assert.equal(typeof fixture.context.submit, "function")

  const result = await fixture.context.submitLegacyPositionReducerOrder({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_ELIGIBLE",
    },
    action: {
      side: "SELL",
      purpose: "RECOVERY_SELL",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
      type: "LIMIT_MAKER",
      price: "2.00",
      quantity: "5.00",
      plan: {
        price: "2.00",
        legacyQuantity: "5.00",
        recoveryQuantity: "0",
      },
    },
    marketMetadata: fixture.marketMetadata,
  })

  assert.equal(result.ok, false, "An unacknowledged SELL cycle reservation must fail closed.")
  assert.ok(latched.length >= 1, "The durable STOP failure callback must run after reservation failure.")
  assert.equal(latched[0].legacyPositionReducerStopWorkflow, fixture.stopWorkflow)
  assert.equal(fixture.brokerCalls.length, 0, "The broker must not receive a SELL without a durable cycle reservation.")
})


nodeTest("refreshes only the rejected LPR symbol after a definite filter rejection without latching STOP", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshCalls = []
  const pauses = []
  const latches = []
  fixture.context.refreshMarketMetadata = async (input) => {
    refreshCalls.push(input)
    return {
      ok: true,
      data: { refreshed: true },
    }
  }
  fixture.context.pause = async (input) => {
    pauses.push(input)
    return { ok: true }
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true }
    },
  })
  const order = {
    market: {
      symbol: "ADAUSDT",
    },
    side: "SELL",
    type: "LIMIT_MAKER",
  }
  const error = Object.assign(
    new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
    { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
  )

  const result = await handleValidationFailure({
    order,
    error,
  })

  assert.equal(result.ok, true)
  assert.equal(refreshCalls.length, 1)
  assert.equal(refreshCalls[0].symbol, "ADAUSDT")
  assert.equal(refreshCalls[0].force, true)
  assert.equal(refreshCalls[0].pairConfig, fixture.context.dependencies.legacyPositionReducerPairs.ADAUSDT)
  assert.equal(latches.length, 0,
    "A broker-confirmed definite filter rejection must refresh the symbol instead of latching strategy STOP.")
  assert.equal(pauses.length, 0)
})

nodeTest("keeps an explicitly unknown filter rejection on the fail-closed LPR STOP path", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshCalls = []
  const latches = []
  fixture.context.refreshMarketMetadata = async (input) => {
    refreshCalls.push(input)
    return { ok: true }
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true }
    },
  })
  const order = {
    market: {
      symbol: "ADAUSDT",
    },
    side: "SELL",
    type: "LIMIT_MAKER",
  }
  const error = Object.assign(
    new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
    {
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
      outcomeUnknown: true,
    },
  )

  await handleValidationFailure({
    order,
    error,
  })

  assert.equal(refreshCalls.length, 0,
    "An explicitly unknown outcome must never authorize a filter refresh or a replacement submission.")
  assert.equal(latches.length, 1)
  assert.equal(latches[0].order, order)
  assert.equal(latches[0].error, error)
})

nodeTest("pauses only the rejected LPR market when the definite filter refresh fails", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshError = new Error("Exchange filter refresh failed")
  const pauses = []
  const latches = []
  fixture.context.refreshMarketMetadata = async () => ({
    ok: false,
    errors: [refreshError],
  })
  fixture.context.pause = async (input) => {
    pauses.push(input)
    return { ok: true }
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true }
    },
  })

  const result = await handleValidationFailure({
    order: {
      market: {
        symbol: "ADAUSDT",
      },
      side: "SELL",
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(result.ok, false)
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].symbol, "ADAUSDT")
  assert.equal(pauses[0].reason, "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED")
  assert.equal(pauses[0].error, refreshError)
  assert.equal(latches.length, 0)
})


nodeTest("latches durable LPR STOP when the market pause fails after filter refresh failure", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshError = new Error("Exchange filter refresh failed")
  const pauseError = new Error("Durable market pause failed")
  const latches = []
  fixture.context.refreshMarketMetadata = async () => ({
    ok: false,
    errors: [refreshError],
  })
  fixture.context.pause = async () => ({
    ok: false,
    errors: [pauseError],
  })
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true,
      data: { durable: true,
      blockerId: "lpr-stop-blocker-1" } }
    },
  })

  const result = await handleValidationFailure({
    order: {
      market: {
        symbol: "ADAUSDT",
      },
      side: "SELL",
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(result.ok, false,
    "A successful durable STOP latch must not turn the failed filter-refresh/pause path into a handled rejection.")
  assert.equal(result.data.stopLatched, true,
    "The failed result must report that durable STOP was successfully latched.")
  assert.equal(result.data.durable, true,
    "The handler must require and expose the durable STOP acknowledgement.")
  assert.equal(result.data.blockerId, "lpr-stop-blocker-1",
    "The failure result must preserve the durable blocker identity.")
  assert.equal(result.errors[0], pauseError,
    "The failed result must preserve the original market-pause error.")
  assert.equal(latches.length, 1,
    "A failed market pause must invoke the durable LPR STOP latch exactly once.")
  assert.equal(latches[0].error, pauseError,
    "The durable STOP fact must retain the market-pause failure as its cause.")
  assert.equal(latches[0].reason, "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED",
    "The durable STOP fact must identify the failed filter-refresh recovery path.")
})


nodeTest("latches durable LPR STOP and returns failure when the market pause throws after filter refresh failure", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshError = new Error("Exchange filter refresh failed")
  const pauseError = new Error("Market pause threw")
  const latches = []
  fixture.context.refreshMarketMetadata = async () => ({
    ok: false,
    errors: [refreshError],
  })
  fixture.context.pause = async () => {
    throw pauseError
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true,
      data: { durable: true,
      blockerId: "lpr-stop-blocker-1" } }
    },
  })

  const result = await handleValidationFailure({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "SELL",
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(result.ok, false,
    "A thrown market-pause error must keep the LPR rejection result failed after STOP is latched.")
  assert.equal(result.data.stopLatched, true,
    "The failed result must expose the acknowledged durable STOP latch.")
  assert.equal(result.data.durable, true,
    "A thrown pause path must preserve the durable STOP acknowledgement.")
  assert.equal(result.data.blockerId, "lpr-stop-blocker-1",
    "The thrown pause path must preserve the durable blocker identity.")
  assert.equal(result.errors[0], pauseError,
    "The thrown market-pause error must remain the primary failure diagnostic.")
  assert.equal(latches.length, 1,
    "A thrown market-pause error must trigger exactly one durable LPR STOP latch.")
  assert.equal(latches[0].error, pauseError,
    "The STOP fact must retain the thrown pause error.")
})

nodeTest("does not claim LPR STOP is latched when durable persistence is not acknowledged", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshError = new Error("Exchange filter refresh failed")
  const pauseError = new Error("Market pause failed")
  fixture.context.refreshMarketMetadata = async () => ({
    ok: false,
    errors: [refreshError],
  })
  fixture.context.pause = async () => {
    throw pauseError
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async () => ({
      ok: true,
      data: { durable: false },
    }),
  })

  const result = await handleValidationFailure({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "SELL",
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(result.ok, false,
    "An unacknowledged durable STOP must remain a failed recovery result.")
  assert.equal(result.data.stopLatched, false,
    "A non-durable STOP response must never be reported as a successful latch.")
  assert.match(result.errors[0].message, /Durable LPR STOP latch was not acknowledged/)
  assert.equal(result.errors[0].cause, pauseError,
    "The durable STOP failure must retain the market-pause error as its cause.")
})

nodeTest("does not apply LPR SELL filter refresh to a definite BUY rejection", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  const refreshCalls = []
  const latches = []
  fixture.context.refreshMarketMetadata = async (input) => {
    refreshCalls.push(input)
    return { ok: true }
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async (input) => {
      latches.push(input)
      return { ok: true }
    },
  })

  const result = await handleValidationFailure({
    order: {
      side: "BUY",
      market: {
        symbol: "ADAUSDT",
      },
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(result, undefined)
  assert.equal(refreshCalls.length, 0)
  assert.equal(latches.length, 0,
    "The durable submission-failure callback owns STOP for BUY; this SELL-only refresh handler must not latch a duplicate fact.")
})


nodeTest("rejects LPR submission composition without the injected order-submitter factory", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  fixture.context.dependencies.createLegacyPositionReducerOrderSubmitter = undefined

  assert.throws(
    () => createConservativeEngineSubmissionContext({
      context: fixture.context,
      isPostOnlyOrderCrossing: () => false,
      latchLegacyPositionReducerSubmissionFailure: async () => ({
        ok: true,
        data: { durable: true },
      }),
    }),
    /must inject the public Legacy Position Reducer order-submitter factory/,
    "Shared bootstrap must fail closed when the public LPR order-submitter factory is absent.",
  )
})


nodeTest("skips LPR submission composition when no LPR markets are configured", () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  fixture.context.dependencies.legacyPositionReducerPairs = {}

  createConservativeEngineSubmissionContext({
    context: fixture.context,
    isPostOnlyOrderCrossing: () => false,
    latchLegacyPositionReducerSubmissionFailure: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  assert.equal(fixture.context.submitLegacyPositionReducerOrder, undefined,
    "The LPR submitter must not be composed when the strategy has no configured markets.")
})

nodeTest("uses the Conservative market configuration when LPR-specific pairs are absent", async () => {
  const fixture = createLegacyPositionReducerSubmissionContextFixture()
  fixture.context.dependencies.legacyPositionReducerPairs = undefined
  const refreshCalls = []
  fixture.context.refreshMarketMetadata = async (input) => {
    refreshCalls.push(input)
    return { ok: true }
  }
  const handleValidationFailure = createLegacyPositionReducerOrderValidationFailureHandler({
    context: fixture.context,
    latchStrategySubmissionFailure: async () => ({ ok: true }),
  })

  await handleValidationFailure({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "SELL",
      type: "LIMIT_MAKER",
    },
    error: Object.assign(
      new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
      { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
    ),
  })

  assert.equal(refreshCalls.length, 1)
  assert.equal(refreshCalls[0].pairConfig, fixture.context.pairs.ADAUSDT,
    "Filter refresh must fall back to the Conservative market configuration.")
})

function createOwnedOrderCancellationValidationContext({ registeredOrder, transitionCalls }) {
  const context = {
    dependencies: {
      broker: {
        getOrder: async () => ({ ok: true }),
        getFills: async () => ({
          ok: true,
          data: [],
        }),
        cancelOrder: async () => ({ ok: true }),
      },
      eventPublisher: { publish: () => ({ ok: true }) },
      logger: {},
    },
    state: {
      registry: {
        getOrder: () => registeredOrder,
        getOwnership: () => ({ strategyId: StrategyId.COIN_GRABBER }),
      },
    },
    pause: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
    cancelOrderWithOperationalState: async (input) => {
      transitionCalls.push(input)
      return { ok: true }
    },
  }
  createConservativeEngineCancellationContext({ context })
  context.cancelOrderWithOperationalState = async (input) => {
    transitionCalls.push(input)
    return { ok: true }
  }
  return context
}

nodeTest("validates owned-order identity and strategy ownership before cancellation", async () => {
  const registeredOrder = {
    clientOrderId: "owned-client",
    brokerOrderId: "owned-broker",
    market: { id: "market-1" },
  }
  const transitionCalls = []
  const context = createOwnedOrderCancellationValidationContext({
    registeredOrder,
    transitionCalls,
  })

  const missingIdentity = await context.cancelOwnedOrder({
    order: { market: { id: "market-1" } },
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(missingIdentity.ok, false)

  const foreignOwner = await context.cancelOwnedOrder({
    order: {
      clientOrderId: "owned-client",
      brokerOrderId: "owned-broker",
      market: { id: "market-1" },
    },
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  assert.equal(foreignOwner.ok, false)

  const canceled = await context.cancelOwnedOrder({
    order: registeredOrder,
    strategyId: StrategyId.COIN_GRABBER,
    reason: "TEST_CANCELLATION",
  })
  assert.equal(canceled.ok, true)
  assert.deepEqual(transitionCalls, [{
    order: registeredOrder,
    reason: "TEST_CANCELLATION",
  }])
})

nodeTest("rejects owned-order cancellation when registry identity or market provenance differs", async () => {
  const registeredOrder = {
    clientOrderId: "registered-client",
    brokerOrderId: "registered-broker",
    market: { id: "market-1" },
  }
  const context = {
    dependencies: {
      broker: {
        getOrder: async () => ({ ok: true }),
        getFills: async () => ({
          ok: true,
          data: [],
        }),
        cancelOrder: async () => ({ ok: true }),
      },
      eventPublisher: { publish: () => ({ ok: true }) },
      logger: {},
    },
    state: {
      registry: {
        getOrder: () => registeredOrder,
        getOwnership: () => ({ strategyId: StrategyId.COIN_GRABBER }),
      },
    },
    pause: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
    cancelOrderWithOperationalState: async () => ({ ok: true }),
  }
  createConservativeEngineCancellationContext({ context })

  const mismatchedBrokerIdentity = await context.cancelOwnedOrder({
    order: {
      ...registeredOrder,
      brokerOrderId: "different-broker",
    },
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(mismatchedBrokerIdentity.ok, false)

  const mismatchedMarket = await context.cancelOwnedOrder({
    order: {
      ...registeredOrder,
      market: { id: "market-2" },
    },
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(mismatchedMarket.ok, false)
})

nodeTest("defaults optional LPR STOP admission callbacks to unblocked", () => {
  const absent = createLegacyPositionReducerStopAdmissionCallbacks({
    dependencies: {},
  })
  const missingMethods = createLegacyPositionReducerStopAdmissionCallbacks({
    dependencies: {
      legacyPositionReducerStopWorkflow: {},
    },
  })
  const historicalAbsent = createRecoverySellerStopAdmissionCallbacks({
    dependencies: {},
  })

  for (const callbacks of [absent, missingMethods, historicalAbsent]) {
    assert.equal(callbacks.isLegacyPositionReducerBuyAdmissionBlocked(), false)
    assert.equal(callbacks.isLegacyPositionReducerSellAdmissionBlocked(), false)
  }
})

nodeTest("uses injected volatility markets and disables protection without a data provider", () => {
  const configuredVolatilityPairs = {
    ADAUSDT: { enabled: true },
  }
  const runtime = createMarketVolatilityRuntime({
    dependencies: {
      volatilityPairs: configuredVolatilityPairs,
    },
    pairs: {
      DOGEUSDT: { enabled: true },
    },
  })

  assert.equal(runtime.volatilityPairs, configuredVolatilityPairs)
  assert.equal(runtime.volatilityProtectionEnabled, false)
  assert.equal(runtime.isVolatilityProtectionEnabledForSymbol("ADAUSDT"), false)
})
