import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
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

test("rejects missing shared Portfolio application ports", () => {
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
  }
  const enqueueTransition = (transition) => Promise.resolve().then(transition)
  const collectThirdAssetCommissions = () => new Map()

  assert.throws(
    () => createPortfolioCapabilities({ state: null }),
    /shared account state/,
  )
  assert.throws(
    () => createPortfolioCapabilities({ state }),
    /account transition queue/,
  )
  assert.throws(
    () => createPortfolioCapabilities({
      state,
      enqueueTransition,
    }),
    /shared commission collector/,
  )
  assert.throws(
    () => createPortfolioCapabilities({
      state,
      enqueueTransition,
      collectThirdAssetCommissions,
    }),
    /shared commission-baseline effect/,
  )
})
