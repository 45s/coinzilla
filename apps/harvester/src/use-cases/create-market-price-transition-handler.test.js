import test from "node:test"
import assert from "node:assert/strict"
import { StrategyId } from "../domain/strategies/strategy-ids.js"
import {
  createFreshMarketPriceWaiter,
  createMarketPriceTransitionHandler,
} from "./create-market-price-transition-handler.js"

const activeBuyOrder = Object.freeze({
  side: "BUY",
  clientOrderId: "harvester-market-price-test-buy",
  brokerOrderId: "market-price-test-broker-buy",
  value: Object.freeze({
    clientOrderId: "harvester-market-price-test-buy",
  }),
})

function createState({
  paused = false,
  operatorPaused = false,
  trailingBuyEnabled = true,
  activeBuyOwnershipStrategyId = StrategyId.COIN_GRABBER,
  activeOrders = [activeBuyOrder],
  initialPrice,
  initialEventId,
} = {}) {
  const state = {
    prices: new Map(),
    marketPriceEventIds: new Map(),
    deferredEvaluations: new Set(),
    lastBuyPrices: new Map(),
    buyReferenceOverrides: new Map(),
    lastAdjustmentPrices: new Map(),
    paused: new Set(),
    operatorPausedMarkets: new Set(),
    trailingBuy: new Map([["DOGEUSDT", trailingBuyEnabled]]),
    registry: {
      getActiveOrders: () => activeOrders,
      getOwnership: ({ clientOrderId, brokerOrderId } = {}) => {
        const ownedOrder = activeOrders.find((order) =>
          order.clientOrderId === clientOrderId && order.brokerOrderId === brokerOrderId)
        return ownedOrder
          ? { strategyId: activeBuyOwnershipStrategyId }
          : undefined
      },
    },
  }

  if (initialPrice) {
    state.prices.set("DOGEUSDT", initialPrice)
  }
  if (initialEventId !== undefined) {
    state.marketPriceEventIds.set("DOGEUSDT", initialEventId)
  }
  if (paused) {
    state.paused.add("DOGEUSDT")
  }
  if (operatorPaused) {
    state.operatorPausedMarkets.add("DOGEUSDT")
  }

  return state
}

function createTransitionActionPorts({ state, trace, notifyFreshMarketPrice }) {
  const assertAcceptedPrice = () => {
    assert.equal(
      state.prices.get("DOGEUSDT")?.price,
      "100.25",
      "The accepted market price must be committed before a transition is invoked.",
    )
    assert.equal(
      state.marketPriceEventIds.get("DOGEUSDT"),
      8,
      "The accepted event identity must be committed before a transition is invoked.",
    )
  }
  return {
    maybeReplaceTrailingBuy: async () => {
      assertAcceptedPrice()
      trace.push("trailing-buy")
      return { ok: true,
        data: { route: "trailing-buy" } }
    },
    evaluateLatestTransition: async () => {
      assertAcceptedPrice()
      trace.push("evaluate")
      return { ok: true,
        data: { route: "evaluate" } }
    },
    evaluateRecoverySellerTransition: async () => {
      assertAcceptedPrice()
      trace.push("recovery-seller")
      return {
        ok: true,
        data: { route: "recovery-seller" },
      }
    },
    nextMarketPriceEventId: () => {
      trace.push("event-id")
      return 8
    },
    notifyFreshMarketPrice,
  }
}

function createTransitionLogger(trace) {
  return {
    debug: ({ message } = {}) => {
      if (message === "Harvester market price event received") {
        trace.push("received")
      }
      if (message === "Harvester market price event skipped") {
        trace.push("stale")
      }
    },
  }
}

function createHandler({ state, trace, isFresh, canTrade, notifyFreshMarketPrice } = {}) {
  return createMarketPriceTransitionHandler({
    state,
    isMarketPriceFresh: () => {
      trace.push("freshness")
      return isFresh
    },
    getCurrentMarketMetadata: () => ({
      market: {
        id: "doge-market",
      },
    }),
    logger: createTransitionLogger(trace),
    getPortfolio: () => ({
      value: {
        snapshot: "portfolio",
      },
    }),
    getRecoveryLedger: () => ({
      value: {
        snapshot: "recovery-ledger",
      },
    }),
    canTrade: () => canTrade,
    ...createTransitionActionPorts({
      state,
      trace,
      notifyFreshMarketPrice,
    }),
  })
}
function createHarness(options = {}) {
  const trace = []
  const state = createState(options)
  const handler = createHandler({
    state,
    trace,
    isFresh: options.isFresh ?? true,
    canTrade: options.canTrade ?? true,
  })

  return {
    handler,
    state,
    trace,
  }
}

const validPriceEvent = Object.freeze({
  symbol: "DOGEUSDT",
  price: "100.25",
  timestamp: 123,
})

test("logs a received stale price before freshness rejection and preserves the accepted cache", async () => {
  const previousPrice = Object.freeze({
    symbol: "DOGEUSDT",
    price: "100.10",
    timestamp: 122,
  })
  const harness = createHarness({
    isFresh: false,
    initialPrice: previousPrice,
    initialEventId: 7,
  })

  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(result.ok, true, "A stale market-price event must be reported as a safe skip rather than an engine failure.")
  assert.equal(result.data.skipped, true, "A stale market-price event must terminate before accepted-price processing.")
  assert.equal(result.data.reason, "STALE_MARKET_PRICE", "The stale-price skip must retain its stable diagnostic reason.")
  assert.deepEqual(
    harness.trace,
    ["event-id", "received", "freshness", "stale"],
    "The event identity and receipt diagnostic must precede the freshness decision, with stale diagnostics emitted before returning.",
  )
  assert.equal(
    harness.state.prices.get("DOGEUSDT"),
    previousPrice,
    "A stale event must not replace the previously accepted immutable market price.",
  )
  assert.equal(
    harness.state.marketPriceEventIds.get("DOGEUSDT"),
    7,
    "A stale event must not replace the identity associated with the previously accepted market price.",
  )
})

test("routes an RS-owned active BUY through its strategy evaluator instead of CG trailing replacement", async () => {
  const harness = createHarness({
    activeBuyOwnershipStrategyId: StrategyId.RECOVERY_SELLER,
  })

  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(result.ok, true, "An RS-owned active BUY must not fail in the CG-specific trailing-BUY workflow.")
  assert.equal(result.data.route, "evaluate", "RS-owned BUY events must reach the shared latest evaluator for RS dispatch.")
  assert.deepEqual(
    harness.trace,
    ["event-id", "received", "freshness", "evaluate"],
    "The shared dispatcher must inspect canonical ownership and bypass CG trailing-BUY repricing for an RS order.",
  )
})

test("commits a fresh price before delegating an eligible active BUY to trailing replacement", async () => {
  const harness = createHarness()

  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(result.ok, true, "A fresh market-price event with an eligible active BUY must complete through the trailing replacement workflow.")
  assert.equal(result.data.route, "trailing-buy", "An eligible active BUY must retain the existing trailing replacement dispatch.")
  assert.deepEqual(
    result.data.recoverySeller,
    { route: "recovery-seller" },
    "The same accepted price must also reach the independent Recovery Seller evaluator after CG trailing replacement.",
  )
  assert.deepEqual(
    harness.trace,
    ["event-id", "received", "freshness", "trailing-buy", "recovery-seller"],
    "The accepted event must run CG trailing replacement and then Recovery Seller evaluation without invoking CG evaluation twice.",
  )
  assert.equal(
    harness.state.prices.get("DOGEUSDT").price,
    "100.25",
    "The trailing replacement workflow must observe the exact accepted decimal-string price.",
  )
  assert.equal(
    Object.isFrozen(harness.state.prices.get("DOGEUSDT")),
    true,
    "The accepted market-price value must remain immutable after the state-commit stage.",
  )
  assert.equal(
    harness.state.marketPriceEventIds.get("DOGEUSDT"),
    8,
    "The accepted market-price event identity must be committed before trailing replacement begins.",
  )
})

const evaluationOnlyScenarios = [
  {
    name: "the strategy market is paused",
    paused: true,
  },
  {
    name: "the operator has paused the market",
    operatorPaused: true,
  },
  {
    name: "trailing BUY is disabled",
    trailingBuyEnabled: false,
  },
  {
    name: "there is no active BUY order",
    activeOrders: [],
  },
]

for (const scenario of evaluationOnlyScenarios) {
  test(`routes an accepted price to normal evaluation when ${scenario.name}`, async () => {
    const harness = createHarness(scenario)

    const result = await harness.handler({
      symbol: "DOGEUSDT",
      priceEvent: validPriceEvent,
    })

    assert.equal(result.ok, true, `A fresh price must continue through the existing evaluator when ${scenario.name}.`)
    assert.equal(result.data.route, "evaluate", `The normal latest-transition evaluator must remain the fallback when ${scenario.name}.`)
    assert.equal(
      harness.trace.includes("trailing-buy"),
      false,
      `Trailing replacement must not run when ${scenario.name}.`,
    )
    assert.equal(
      harness.trace.includes("evaluate"),
      true,
      `The accepted price must still reach normal strategy evaluation when ${scenario.name}.`,
    )
    assert.equal(
      harness.state.deferredEvaluations.has("DOGEUSDT"),
      false,
      "Market-local pause and strategy fallback paths must not create a global deferred replay.",
    )
  })
}


test("queues an accepted price without consuming it while global trading readiness is closed", async () => {
  const harness = createHarness({ canTrade: false })
  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(result.ok, true, "A valid price accepted during closed readiness must be retained without becoming a processing error.")
  assert.deepEqual(result.data, {
    deferred: true,
    reason: "TRADING_NOT_READY",
    symbol: "DOGEUSDT",
  })
  assert.equal(harness.trace.includes("evaluate"), false, "The transition must not be consumed while the global gate is closed.")
  assert.equal(harness.state.deferredEvaluations.has("DOGEUSDT"), true, "The existing deferred-evaluation queue must retain the symbol for activation replay.")
})

test("returns a validation error for a malformed price before allocating an event identity", async () => {
  const harness = createHarness()
  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "DOGEUSDT",
      price: "0",
      timestamp: 123,
    },
  })

  assert.equal(result.ok, false, "A zero market price must fail domain validation before entering the accepted-price workflow.")
  assert.match(
    result.errors[0].message,
    /positive decimal string/,
    "The invalid-price result must preserve the domain validation reason.",
  )
  assert.deepEqual(
    harness.trace,
    [],
    "A malformed price must not allocate an event identity, log an accepted event, or dispatch a strategy transition.",
  )
})

test("returns a validation error for a subscription-symbol mismatch before allocating an event identity", async () => {
  const harness = createHarness()
  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: {
      symbol: "ETHUSDT",
      price: "100.25",
      timestamp: 123,
    },
  })

  assert.equal(result.ok, false, "A market-price event for a different subscription symbol must fail closed.")
  assert.match(
    result.errors[0].message,
    /symbol does not match subscription/,
    "The validation result must explain that the normalized event does not belong to the subscribed market.",
  )
  assert.deepEqual(
    harness.trace,
    [],
    "A symbol-mismatched event must not allocate an event identity, emit accepted-event diagnostics, or dispatch a strategy transition.",
  )
})

test("invalidates a safe shutdown marker when a later accepted price arrives", async () => {
  const harness = createHarness()
  const { state } = harness
  state.shutdownBuyGate = true
  state.shutdownSafetyBySymbol = new Map([
    ["DOGEUSDT", {
      status: "SAFE_TO_SHUTDOWN",
      blockers: [],
      revision: 1,
    }],
  ])
  state.invalidateShutdownSafety = ({ symbol, reason }) => {
    state.shutdownSafetyBySymbol.set(symbol, {
      status: "UNSAFE",
      blockers: [reason],
      revision: 2,
    })
  }

  const result = await harness.handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(result.ok, true, "A late fresh price must continue through recovery-only evaluation.")
  assert.equal(
    state.shutdownSafetyBySymbol.get("DOGEUSDT").status,
    "UNSAFE",
    "Accepted market evidence must invalidate the previous SAFE_TO_SHUTDOWN marker.",
  )
  assert.deepEqual(
    state.shutdownSafetyBySymbol.get("DOGEUSDT").blockers,
    ["LATE_MARKET_PRICE_EVIDENCE"],
    "The invalidated marker must explain why a new recovery proof is required.",
  )
})

test("resolves a fresh-price waiter only after an accepted market stream event", async () => {
  const state = createState()
  const timerHandles = []
  const waiter = createFreshMarketPriceWaiter({
    state,
    isMarketPriceFresh: (price) => price.timestamp === validPriceEvent.timestamp,
    setTimeoutFn: (...args) => {
      const [callback, timeoutMs] = args
      const handle = {
        callback,
        timeoutMs,
        cleared: false,
      }
      timerHandles.push(handle)
      return handle
    },
    clearTimeoutFn: (handle) => {
      handle.cleared = true
    },
  })
  const pending = waiter.waitForFreshMarketPrice({
    symbol: "DOGEUSDT",
    timeoutMs: 5_000,
  })
  const trace = []
  const handler = createHandler({
    state,
    trace,
    isFresh: true,
    canTrade: false,
    notifyFreshMarketPrice: waiter.notifyFreshMarketPrice,
  })

  await handler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })

  assert.equal(await pending, state.prices.get("DOGEUSDT"))
  assert.equal(timerHandles.length, 1)
  assert.equal(timerHandles[0].timeoutMs, 5_000)
  assert.equal(timerHandles[0].cleared, true, "Resolving the waiter must cancel its deadline timer.")
})

test("does not resolve a fresh-price waiter for a rejected stale event", async () => {
  const state = createState()
  const waiter = createFreshMarketPriceWaiter({
    state,
    isMarketPriceFresh: (price) => price.timestamp === validPriceEvent.timestamp,
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  })
  const pending = waiter.waitForFreshMarketPrice({
    symbol: "DOGEUSDT",
    timeoutMs: 5_000,
  }).then(() => "resolved")
  const staleHandler = createHandler({
    state,
    trace: [],
    isFresh: false,
    canTrade: false,
    notifyFreshMarketPrice: waiter.notifyFreshMarketPrice,
  })
  await staleHandler({
    symbol: "DOGEUSDT",
    priceEvent: {
      ...validPriceEvent,
      timestamp: validPriceEvent.timestamp - 1,
    },
  })

  assert.equal(
    await Promise.race([pending, Promise.resolve("pending")]),
    "pending",
    "A rejected stale event must not satisfy the fresh-price wait.",
  )
  const freshHandler = createHandler({
    state,
    trace: [],
    isFresh: true,
    canTrade: false,
    notifyFreshMarketPrice: waiter.notifyFreshMarketPrice,
  })
  await freshHandler({
    symbol: "DOGEUSDT",
    priceEvent: validPriceEvent,
  })
  assert.equal(await pending, "resolved")
})

test("fails a fresh-price wait with a specific timeout and removes the waiter", async () => {
  const state = createState()
  let timeoutCallback
  let cleared = false
  const waiter = createFreshMarketPriceWaiter({
    state,
    isMarketPriceFresh: () => false,
    setTimeoutFn: (...args) => {
      const [callback, timeoutMs] = args
      assert.equal(timeoutMs, 5_000)
      timeoutCallback = callback
      return "timer"
    },
    clearTimeoutFn: (handle) => {
      assert.equal(handle, "timer")
      cleared = true
    },
  })
  const pending = waiter.waitForFreshMarketPrice({
    symbol: "DOGEUSDT",
    timeoutMs: 5_000,
  })

  timeoutCallback()
  await assert.rejects(
    pending,
    (error) => error.code === "MARKET_PRICE_REFRESH_TIMEOUT" && error.symbol === "DOGEUSDT",
  )
  assert.equal(cleared, true, "Timeout cleanup must clear the deadline timer.")
})

test("cancels a fresh-price wait when its shutdown signal is aborted", async () => {
  const state = createState()
  let cleared = false
  const controller = new AbortController()
  const waiter = createFreshMarketPriceWaiter({
    state,
    isMarketPriceFresh: () => false,
    setTimeoutFn: () => "timer",
    clearTimeoutFn: () => {
      cleared = true
    },
  })
  const pending = waiter.waitForFreshMarketPrice({
    symbol: "DOGEUSDT",
    timeoutMs: 5_000,
    signal: controller.signal,
  })

  controller.abort(new Error("shutdown cancelled"))
  await assert.rejects(
    pending,
    (error) => error.code === "MARKET_PRICE_REFRESH_ABORTED",
  )
  assert.equal(cleared, true, "Aborting the wait must clear the deadline timer.")
})

