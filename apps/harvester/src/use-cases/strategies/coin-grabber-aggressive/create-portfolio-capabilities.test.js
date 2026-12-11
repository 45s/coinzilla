import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { createPortfolioCapabilities } from "./create-portfolio-capabilities.js"

function createCapabilities() {
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    updateQueue: Promise.resolve(),
  }
  const enqueueTransition = (transition) => {
    const task = state.updateQueue.then(transition)
    state.updateQueue = task.then(() => undefined, () => undefined)
    return task
  }
  return createPortfolioCapabilities({
    state,
    enqueueTransition,
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: {},
  })
}

test("exposes all strategy-owned Aggressive Portfolio capabilities", () => {
  const capabilities = createCapabilities()

  for (const capability of [
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]) {
    assert.equal(typeof capabilities[capability], "function")
  }
})
