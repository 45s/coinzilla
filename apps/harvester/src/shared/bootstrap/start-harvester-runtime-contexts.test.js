import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createHarvesterMarketDataFreshness, createHarvesterPortfolioWorkflow } from "./start-harvester-runtime-contexts.js"
import { Portfolio } from "../../domain/portfolio/portfolio.js"

nodeTest("evaluates market price and book freshness against the injected startup clock", () => {
  const marketPriceIntake = new Map([
    ["ADAUSDT", {
      marketStreamHealthCapabilityStatus: "SUPPORTED",
      marketStreamHealthSnapshot: { status: "OBSERVING" },
    }],
    ["BTCUSDT", {
      marketStreamHealthCapabilityStatus: "SUPPORTED",
      marketStreamHealthSnapshot: { status: "OBSERVING" },
    }],
  ])
  const freshness = createHarvesterMarketDataFreshness({
    startup: {
      now: () => 10_000,
    },
    resources: {
      marketPriceIntake,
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


nodeTest("blocks engine price freshness when the provider health capability is unsupported or unknown", () => {
  const marketPriceIntake = new Map([
    ["ADAUSDT", {
      marketStreamHealthCapabilityStatus: "UNSUPPORTED",
      marketStreamHealthSnapshot: { status: "HEALTHY" },
    }],
  ])
  const freshness = createHarvesterMarketDataFreshness({
    startup: { now: () => 10_000 },
    resources: { marketPriceIntake },
  })
  const freshPrice = {
    symbol: "ADAUSDT",
    timestamp: 9_999,
  }

  assert.equal(freshness.isMarketPriceFresh(freshPrice), false)
  marketPriceIntake.get("ADAUSDT").marketStreamHealthCapabilityStatus = "UNKNOWN"
  assert.equal(freshness.isMarketPriceFresh(freshPrice), false)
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


nodeTest("keeps read-only engine price freshness independent of trading health admission", () => {
  const freshness = createHarvesterMarketDataFreshness({
    startup: {
      now: () => 10_000,
      tradingEnabled: false,
    },
    resources: {
      marketPriceIntake: new Map([
        ["ADAUSDT", {
          marketStreamHealthCapabilityStatus: "UNKNOWN",
          marketStreamHealthSnapshot: null,
        }],
      ]),
    },
  })

  assert.equal(freshness.isMarketPriceFresh({
    symbol: "ADAUSDT",
    timestamp: 9_999,
  }), true)
})

nodeTest("blocks engine price freshness only while normalized broker health is unsafe", () => {
  const marketPriceIntake = new Map([
    ["ADAUSDT", {
      marketStreamHealthCapabilityStatus: "SUPPORTED",
      marketStreamHealthSnapshot: {
        status: "RECOVERING",
      },
    }],
    ["BTCUSDT", {
      marketStreamHealthCapabilityStatus: "SUPPORTED",
      marketStreamHealthSnapshot: { status: "OBSERVING" },
    }],
  ])
  const freshness = createHarvesterMarketDataFreshness({
    startup: {
      now: () => 10_000,
    },
    resources: {
      marketPriceIntake,
    },
  })
  const freshPrice = {
    symbol: "ADAUSDT",
    timestamp: 9_999,
  }

  assert.equal(freshness.isMarketPriceFresh(freshPrice), false)
  marketPriceIntake.get("ADAUSDT").marketStreamHealthSnapshot = {
    status: "DEGRADED",
  }
  assert.equal(freshness.isMarketPriceFresh(freshPrice), true, "A suspected gap must remain non-blocking during the broker grace period.")
  marketPriceIntake.get("ADAUSDT").marketStreamHealthSnapshot = {
    status: "RECOVERING",
  }
  assert.equal(freshness.isMarketPriceFresh(freshPrice), false)
  marketPriceIntake.get("ADAUSDT").marketStreamHealthSnapshot = {
    status: "RECOVERED",
  }
  assert.equal(freshness.isMarketPriceFresh(freshPrice), true)
  assert.equal(
    freshness.isMarketPriceFresh({
      symbol: "BTCUSDT",
      timestamp: 9_999,
    }),
    true,
    "A liveness failure must not affect a sibling market.",
  )
})
