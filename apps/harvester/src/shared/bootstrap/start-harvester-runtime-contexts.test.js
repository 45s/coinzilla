import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createHarvesterMarketDataFreshness, createHarvesterPortfolioWorkflow, initializeHarvesterMarketMetadata } from "./start-harvester-runtime-contexts.js"
import { Portfolio } from "../../domain/portfolio/portfolio.js"

nodeTest("evaluates market price and book freshness against the injected startup clock", () => {
  const freshness = createHarvesterMarketDataFreshness({
    startup: {
      now: () => 10_000,
    },
  })
  assert.equal(freshness.isMarketPriceFresh({
    symbol: "ADAUSDT",
    timestamp: 8_000,
  }), true, "A market price within the freshness window must be accepted.")
  assert.equal(freshness.isMarketPriceFresh({
    symbol: "ADAUSDT",
    timestamp: 0,
  }), false, "A stale market price must be rejected.")
  assert.equal(freshness.isMarketBookFresh({
    symbol: "ADAUSDT",
    timestamp: 8_000,
  }), true, "A fresh book ticker must be accepted.")
  assert.equal(freshness.isMarketBookFresh({
    symbol: "ADAUSDT",
    timestamp: 0,
  }), false, "A stale book ticker must be rejected.")
})


nodeTest("composes strategy-owned capabilities for the trading-engine Portfolio workflow", () => {
  const sharedState = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    updateQueue: Promise.resolve(),
  }
  const portfolioWorkflow = createHarvesterPortfolioWorkflow({
    startup: {
      evaluateStrategy: () => ({ action: "NO_ACTION" }),
      logger: {},
    },
    portfolio: {
      accountRuntime: { state: sharedState },
    },
  })

  assert.equal(portfolioWorkflow.getPortfolio(), sharedState.portfolio)
  for (const capability of [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]) {
    assert.equal(
      typeof portfolioWorkflow[capability],
      "function",
      `The trading-engine Portfolio workflow must compose ${capability}.`,
    )
  }
})

nodeTest("fails when a configured LPR market has no loaded metadata", async () => {
  const portfolio = {
    marketMetadata: new Map(),
    legacyPositionReducerMarketMetadata: new Map(),
    legacyPositionReducerWorkflow: {
      initializeLegacyPositions: async () => ({ ok: true }),
    },
  }
  await assert.rejects(
    initializeHarvesterMarketMetadata({
      startup: {
        pairs: {},
        legacyPositionReducerPairs: {
          BTCUSDT: {
            legacyPosition: {
              invested: "10",
              quantity: "0.1",
            },
          },
        },
        eventPublisher: {},
        logger: {},
      },
      portfolio,
      resources: { broker: {} },
    }),
    /Legacy Position Reducer market metadata is unavailable for BTCUSDT/,
  )
})

nodeTest("surfaces durable LPR basis initialization failures and their fallback error", async () => {
  const createInput = (initializeLegacyPositions) => ({
    startup: {
      pairs: {},
      legacyPositionReducerPairs: {},
      eventPublisher: {},
      logger: {},
    },
    portfolio: {
      marketMetadata: new Map(),
      legacyPositionReducerMarketMetadata: new Map(),
      legacyPositionReducerWorkflow: {
        initializeLegacyPositions,
      },
    },
    resources: { broker: {} },
  })
  const persistenceFailure = new Error("legacy basis append failed")
  await assert.rejects(
    initializeHarvesterMarketMetadata(createInput({
      initializeLegacyPositions: async ({ records }) => {
        assert.deepEqual(records, [])
        return {
          ok: false,
          errors: [persistenceFailure],
        }
      },
    })),
    persistenceFailure,
  )
  await assert.rejects(
    initializeHarvesterMarketMetadata(createInput({
      initializeLegacyPositions: async () => ({
        ok: false,
        errors: [],
      }),
    })),
    /Legacy Position Reducer legacy basis initialization was not committed/,
  )
})
