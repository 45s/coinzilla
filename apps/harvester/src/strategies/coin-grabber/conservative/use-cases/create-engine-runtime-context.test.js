import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createConservativeEngineCancellationContext,
  createConservativeEngineSubmissionContext,
  createLegacyPositionReducerStopAdmissionCallbacks,
  createMarketVolatilityRuntime,
  createRecoverySellerStopAdmissionCallbacks,
  createSerializedTransitionQueue,
  createStrategyPausedPublisher,
} from "./create-engine-runtime-context.js"
import { Asset, Market, Money, Quantity, TradingRules } from "@coinzilla/entities"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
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

nodeTest("awaits strategy-paused event acknowledgement before allowing BUY cancellation", async () => {
  const events = []
  let releasePublication
  const publicationGate = new Promise((resolve) => {
    releasePublication = resolve
  })
  const publishStrategyPaused = createStrategyPausedPublisher({
    eventPublisher: {
      publish: async (event) => {
        events.push(event)
        await publicationGate
        return { ok: true }
      },
    },
  })
  let publicationCompleted = false
  const publication = publishStrategyPaused({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    error: new Error("forced strategy evaluation failure"),
  }).then((result) => {
    publicationCompleted = true
    return result
  })

  await Promise.resolve()
  assert.equal(events.length, 1, "The pause event must be submitted before publication is awaited.")
  assert.equal(events[0].name, "strategy.paused", "The published event must use the canonical strategy-paused name.")
  assert.equal(publicationCompleted, false, "The pause workflow must remain blocked until EventBus acknowledgement.")

  releasePublication()
  const result = await publication
  assert.equal(result.ok, true, "A successful EventBus acknowledgement must complete pause publication.")
  assert.equal(publicationCompleted, true, "The pause workflow may continue only after acknowledgement.")
})

nodeTest("fails closed when strategy-paused event publication is unavailable or unacknowledged", async () => {
  const missingPublisher = createStrategyPausedPublisher({
    eventPublisher: {},
  })
  const skipped = await missingPublisher({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(skipped.ok, true, "An absent optional event publisher must retain the documented skip behavior.")
  assert.equal(skipped.skipped, true, "A missing publisher must be reported as skipped, not acknowledged.")

  const invalidInput = await createStrategyPausedPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
  })({
    symbol: "",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(invalidInput.ok, false, "Invalid pause-event data must not be published.")

  const rejected = await createStrategyPausedPublisher({
    eventPublisher: {
      publish: () => ({
        ok: false,
        errors: [new Error("event publication rejected")],
      }),
    },
  })({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(rejected.ok, false, "An explicit EventBus rejection must remain a failed publication.")

  const unacknowledged = await createStrategyPausedPublisher({
    eventPublisher: {
      publish: () => undefined,
    },
  })({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(unacknowledged.ok, false, "A missing publication acknowledgement must fail closed.")

  const thrown = await createStrategyPausedPublisher({
    eventPublisher: {
      publish: () => {
        throw new Error("event publisher unavailable")
      },
    },
  })({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
  })
  assert.equal(thrown.ok, false, "A thrown publication failure must be converted to a failed result.")
  assert.match(thrown.errors[0].message, /event publisher unavailable/)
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
