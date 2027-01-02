import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import {
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { createGridRuntimeState } from "./runtime-state.js"

function createContext(overrides = {}) {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
            pricePrecision: 4,
    quantityPrecision: 2,
    settingsId: "grid-manager-test",
  })
  return createGridRuntimeState({
    settings,
    submitLimitOrder: async (order) => ({
      ...order,
      id: "order-1",
    }),
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    ...overrides,
  })
}

import { createGridMarketManager } from "./create-market-manager.js"

test("submits the previous empty BUY level on an exact price transition", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = "12"
  const submitted = []
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
    },
    processPendingFilledOrders: async () => {},
  })

  await manager.observePrice({
    currentPrice: "13",
  })

  assert.deepEqual(submitted, [
    {
      side: "BUY",
      price: "11",
    },
  ])
})

function createSequentialStartContext({ wait }) {
  const settings = createGridSettings({
    minRangePrice: "1",
    maxRangePrice: "102",
    levels: 101,
    investmentLimit: "202",
    symbol: "TESTUSDT",
            pricePrecision: 5,
    quantityPrecision: 2,
    settingsId: "grid-sequential-start",
  })
  const context = createGridRuntimeState({
    settings,
    submitLimitOrder: async () => undefined,
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    wait,
  })
  context.currentPrice = "103"
  return context
}

test("submits initial BUY orders sequentially and waits before order 100", async () => {
  const submitted = []
  const context = createSequentialStartContext({
    wait: async (milliseconds) => {
      assert.equal(milliseconds, 10_000)
      assert.equal(submitted.length, 99)
    },
  })
  let active = 0
  let maximumActive = 0
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      active += 1
      maximumActive = Math.max(maximumActive, active)
      submitted.push(order)
      await Promise.resolve()
      active -= 1
      return { id: `buy-${submitted.length}` }
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.start()

  assert.equal(result.initialBuyLevels, 101)
  assert.equal(submitted.length, 101)
  assert.equal(maximumActive, 1)
})


test("stops the initial BUY batch before order 100 when shutdown begins during the batch delay", async () => {
  const submitted = []
  const context = createSequentialStartContext({
    wait: async (milliseconds) => {
      assert.equal(milliseconds, 10_000)
      assert.equal(submitted.length, 99)
      context.stopping = true
    },
  })
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: `buy-${submitted.length}` }
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.start()

  assert.equal(result.started, false)
  assert.equal(result.deferred, true)
  assert.equal(result.reason, "runtime-stopping")
  assert.equal(result.initialBuyLevels, 99)
  assert.equal(context.running, false)
  assert.equal(submitted.length, 99)
})

function createUnacknowledgedInitialBuyManager({ traceRecords,
  attempts,
  acceptedOrders }) {
  const context = createContext({
    logger: {
      debug: (record) => traceRecords.push(record),
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  })
  context.currentPrice = "12"
  let rejectFirst = true
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      attempts.push(order)
      if (rejectFirst) {
        rejectFirst = false
        return undefined
      }
      const submitted = {
        ...order,
        id: `buy-${acceptedOrders.length + 1}`,
      }
      acceptedOrders.push(submitted)
      return submitted
    },
    processPendingFilledOrders: async () => {},
  })
  return { context,
    manager }
}

function assertInitialBuyRetryWasAcknowledged({ context,
  retry,
  attempts,
  acceptedOrders }) {
  assert.equal(retry.started, true)
  assert.equal(retry.initialBuyLevels, 2)
  assert.equal(context.running, true)
  assert.deepEqual(attempts, [
    { side: "BUY",
      price: "11" },
    { side: "BUY",
      price: "11" },
    { side: "BUY",
      price: "10" },
  ])
  assert.equal(acceptedOrders.length, 2)
}

test("does not mark Grid startup running when an initial BUY submission is unacknowledged", async () => {
  const traceRecords = []
  const attempts = []
  const acceptedOrders = []
  const { context,
    manager } = createUnacknowledgedInitialBuyManager({
    traceRecords,
    attempts,
    acceptedOrders,
  })

  const first = await manager.start()
  assert.equal(first.started, false)
  assert.equal(first.deferred, true)
  assert.equal(first.reason, "initial-order-submission-not-acknowledged")
  assert.equal(first.initialBuyLevels, 0)
  assert.equal(context.running, false)
  assert.deepEqual(attempts, [{ side: "BUY",
    price: "11" }])

  const retry = await manager.start()
  assertInitialBuyRetryWasAcknowledged({
    context,
    retry,
    attempts,
    acceptedOrders,
  })
  const outcomeRecords = traceRecords.filter((record) =>
    /(?:output|failure|decision|skipped)$/.test(
      record.message?.replace("GRID_ORDER_TRACE ", ""),
    ))
  assert.ok(outcomeRecords.length > 0)
  assert.ok(
    outcomeRecords.every((record) => typeof record.REASON === "string"),
    "Every Grid startup and initial-order outcome must include a human-readable REASON.",
  )
})


test("returns a truthful WAIT decision while the initial Grid startup delay is active", async () => {
  const context = createContext()
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      throw new Error("Grid must not submit before the startup delay expires.")
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "13" })

  assert.equal(result.decision.outcome, "WAIT")
  assert.equal(result.decision.reasonCode, "GRID_STARTUP_DELAY")
  assert.match(result.decision.explanation, /waiting for its configured startup delay/)
})

test("returns an explicit reason when Grid is blocked by its own readiness gate", async () => {
  const context = createContext({
    isTradingReady: () => false,
  })
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      throw new Error("Grid must not submit while readiness is closed.")
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "12" })

  assert.equal(result.decision.outcome, "WAIT")
  assert.equal(result.decision.reasonCode, "GRID_TRADING_NOT_READY")
  assert.match(result.decision.explanation, /strategy-specific trading readiness gate is closed/)
})

test("reports a running Grid with no initial BUY level below the current price", async () => {
  let currentTime = 0
  const context = createContext({
    now: () => currentTime,
  })
  currentTime = 11_000
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      throw new Error("No initial BUY level should be submitted at the grid minimum.")
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "10" })

  assert.equal(result.decision.outcome, "NO_ACTION")
  assert.equal(result.decision.reasonCode, "GRID_NO_INITIAL_BUY_LEVELS")
  assert.match(result.decision.explanation, /no configured BUY level is below the current market price/)
})

test("reports a broker rejection as a blocked initial Grid submission", async () => {
  let currentTime = 0
  const context = createContext({
    now: () => currentTime,
  })
  currentTime = 11_000
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => ({
      rejected: true,
      error: {
        code: "PERCENT_PRICE_BY_SIDE",
        message: "Price is outside the exchange side-specific price band.",
      },
    }),
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "12.5" })

  assert.equal(result.decision.outcome, "BLOCKED")
  assert.equal(result.decision.reasonCode, "GRID_INITIAL_ORDER_SUBMISSION_REJECTED")
  assert.match(result.decision.explanation, /PERCENT_PRICE_BY_SIDE/)
  assert.match(result.decision.explanation, /side-specific price band/)
})

test("preserves the submission gate reason when a Grid transition BUY is deferred", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => ({
      deferred: true,
      reasonCode: "MARKET_PRICE_STALE",
      reason: "REASON: BUY submission blocked because market price timestamp 1000 failed the configured freshness predicate.",
    }),
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "13" })

  assert.equal(result.decision.outcome, "WAIT")
  assert.equal(result.decision.reasonCode, "GRID_SUBMISSION_MARKET_PRICE_STALE")
  assert.match(result.decision.explanation, /market price timestamp 1000/)
})

test("reports a broker rejection for a Grid level-transition BUY", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => ({
      rejected: true,
      error: {
        code: "PERCENT_PRICE_BY_SIDE",
        message: "Price is outside the exchange side-specific price band.",
      },
    }),
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "13" })

  assert.equal(result.decision.outcome, "BLOCKED")
  assert.equal(result.decision.reasonCode, "GRID_TRANSITION_BUY_REJECTED")
  assert.match(result.decision.explanation, /PERCENT_PRICE_BY_SIDE/)
})

test("returns an explicit no-action decision for an in-range price without an eligible level transition", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => undefined,
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "12.5" })

  assert.equal(result.decision.outcome, "NO_ACTION")
  assert.equal(result.decision.reasonCode, "GRID_NO_LEVEL_TRANSITION")
  assert.match(result.decision.explanation, /no unoccupied prior BUY level is eligible/)
})

test("skips non-string, malformed, and unchanged Grid market prices with explicit reasons", async () => {
  const context = createContext()
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      throw new Error("Invalid or unchanged prices must not submit Grid orders.")
    },
    processPendingFilledOrders: async () => {},
  })

  const nonString = await manager.observePrice({ currentPrice: 12 })
  const malformed = await manager.observePrice({ currentPrice: "not-a-price" })
  const unchanged = await manager.observePrice({ currentPrice: "12" })

  assert.equal(nonString.decision.reasonCode, "GRID_MARKET_PRICE_INVALID")
  assert.equal(malformed.decision.reasonCode, "GRID_MARKET_PRICE_INVALID")
  assert.equal(unchanged.decision.reasonCode, "GRID_MARKET_PRICE_UNCHANGED")
})

test("waits without changing Grid levels when the market price is outside the configured range", async () => {
  const debugRecords = []
  const warnings = []
  const context = createContext({
    logger: {
      debug: (event) => debugRecords.push(event),
      warn: (event) => warnings.push(event),
    },
  })
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      throw new Error("An out-of-range price must not submit Grid orders.")
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({ currentPrice: "15" })

  assert.equal(result.decision.outcome, "WAIT")
  assert.equal(result.decision.reasonCode, "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE")
  assert.equal(warnings.length, 0, "Normal out-of-range decisions must not be promoted to WARN.")
  assert.ok(debugRecords.some((event) =>
    event.message === "GRID_ORDER_TRACE market_price.decision.output" &&
    event.reasonCode === "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE"),
  "The out-of-range decision must remain available as a DEBUG trace.")
})

test("rejects a start request after the Grid runtime has stopped", async () => {
  const context = createContext()
  context.stopped = true
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => undefined,
    processPendingFilledOrders: async () => {},
  })

  await assert.rejects(manager.start(), (error) =>
    error instanceof GridRuntimeError
      && error.code === GRID_RUNTIME_ERROR_CODES.RUNTIME_STOPPED)
})


test("blocks an initial Grid retry when the broker submission outcome is unknown", async () => {
  const context = createContext()
  context.currentPrice = "12"
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => ({
      unknown: true,
      deferred: true,
      reasonCode: "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN",
      reason: "The broker acknowledgement is missing; exact identity reconciliation is required.",
    }),
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.start()

  assert.equal(result.started, false)
  assert.equal(result.deferred, true)
  assert.equal(result.unknown, true)
  assert.equal(result.reasonCode, "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN")
  assert.match(result.reason, /outcome-unknown/i)
  assert.match(result.submissionExplanation, /exact identity reconciliation is required/i)
})


test("blocks all new Grid market-price decisions while a broker submission outcome is unresolved", async () => {
  const context = createContext()
  context.submissionUnresolved = true
  context.currentPrice = "11"
  let submissions = 0
  const manager = createGridMarketManager({
    context,
    placeOrder: async () => {
      submissions += 1
      return { id: "must-not-submit" }
    },
    processPendingFilledOrders: async () => {},
  })

  const result = await manager.observePrice({
    currentPrice: "12",
    marketPriceTimestamp: 1_800_000_000_000,
  })

  assert.equal(result.decision.outcome, "BLOCKED")
  assert.equal(result.decision.reasonCode, "GRID_SUBMISSION_OUTCOME_UNKNOWN")
  assert.match(result.decision.explanation, /exact broker\/client order identity reconciliation/)
  assert.equal(submissions, 0)
})
