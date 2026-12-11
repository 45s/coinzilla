import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createHarvesterMarketDataFreshness } from "./runtime-contexts.js"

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

import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { createHarvesterPortfolioWorkflow } from "./runtime-contexts.js"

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
