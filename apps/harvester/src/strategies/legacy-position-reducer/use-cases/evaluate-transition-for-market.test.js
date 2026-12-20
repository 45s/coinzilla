import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  evaluateLegacyPositionReducerTransitionForMarket,
} from "./evaluate-transition-for-market.js"

nodeTest("returns the Conservative result unchanged when the market has no Legacy Position Reducer route", async () => {
  const conservativeResult = {
    ok: true,
    data: {
      submittedOrders: [],
    },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {},
    },
    options: {
      symbol: "ADAUSDT",
    },
    conservativeResult,
  })

  assert.equal(result, conservativeResult, "A market without an RS route must preserve the Conservative result")
})

nodeTest("combines a successful Legacy Position Reducer result for its explicitly owned market", async () => {
  const calls = []
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        RSUSDT: {
          enabled: true,
        },
      },
      evaluateLegacyPositionReducerTransition: async (options) => {
        calls.push(options)
        return {
          ok: true,
          data: {
            submitted: true,
          },
        }
      },
    },
    options: {
      symbol: "RSUSDT",
    },
    conservativeResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })

  assert.equal(calls.length, 1, "The RS evaluator must run once for its explicitly owned market")
  assert.equal(result.data.legacyPositionReducer.submitted, true, "The combined result must retain the RS result")
})


function createLegacyPositionReducerDependencies({
  calls,
  logger,
  pairs,
  workflow,
  stopWorkflow,
  authorizer,
  submitOrder,
  marketMetadata,
}) {
  return {
    legacyPositionReducerPairs: pairs,
    legacyPositionReducerWorkflow: workflow,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    authorizeLegacyPositionReducerAction: authorizer,
    submitLegacyPositionReducerOrder: submitOrder,
    getLegacyPositionReducerMarketMetadata: () => marketMetadata,
    legacyPositionReducerLogger: logger,
    evaluateLegacyPositionReducerTransition: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: { submitted: true },
      }
    },
    state: {},
    hasBlockingOpenOrdersForSymbol: () => false,
    getPortfolio: () => ({}),
    getRecoveryLedger: () => ({}),
    getCurrentMarketMetadata: () => marketMetadata,
    getAccountSnapshot: () => ({}),
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
    pause: async () => ({ ok: true }),
    eventPublisher: {},
    submit: submitOrder,
    canTrade: () => true,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
  }
}

nodeTest("maps historical Recovery Seller runtime dependencies only at the compatibility boundary", async () => {
  const calls = []
  const loggerCalls = []
  const pairs = { ADAUSDT: { enabled: true } }
  const workflow = { name: "historical-workflow" }
  const stopWorkflow = { name: "historical-stop-workflow" }
  const authorizer = () => ({ ok: true })
  const submitOrder = () => ({ ok: true })
  const marketMetadata = { symbol: "ADAUSDT" }
  const logger = {
    debug: (event) => loggerCalls.push(event),
    error: (event) => loggerCalls.push(event),
  }
  const conservativeResult = {
    ok: true,
    data: { submittedOrders: [] },
  }
  const dependencies = createLegacyPositionReducerDependencies({
    calls,
    logger,
    pairs,
    workflow,
    stopWorkflow,
    authorizer,
    submitOrder,
    marketMetadata,
  })
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies,
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].legacyPositionReducerPairs, pairs)
  assert.equal(calls[0].legacyPositionReducerWorkflow, workflow)
  assert.equal(calls[0].legacyPositionReducerStopWorkflow, stopWorkflow)
  assert.equal(calls[0].authorizeLegacyPositionReducerAction, authorizer)
  assert.equal(calls[0].submitLegacyPositionReducerOrder, submitOrder)
  assert.equal(calls[0].getLegacyPositionReducerMarketMetadata(), marketMetadata)
  assert.equal(calls[0].logger, logger)
  assert.equal(result.data.legacyPositionReducer.submitted, true)
  assert.ok(loggerCalls.length >= 2)
})

nodeTest("preserves skipped LPR decisions and correlates them to the market event", async () => {
  const loggerCalls = []
  const conservativeResult = {
    ok: true,
    data: { submittedOrders: [] },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-42"]]),
      },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
        error: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          skipped: true,
          reason: "NO_REDUCIBLE_POSITION",
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(
    result.data.legacyPositionReducer.reason,
    "NO_REDUCIBLE_POSITION",
    "A skipped LPR evaluation must remain visible in the combined strategy result.",
  )
  assert.ok(
    loggerCalls.every((event) => event.marketEventId === "market-event-42"),
    "LPR evaluation start and completion must carry the engine market-event correlation ID.",
  )
  assert.equal(
    loggerCalls[1].reasonCode,
    "NO_REDUCIBLE_POSITION",
    "The skipped reason must be available as a stable diagnostic reason code.",
  )
})

