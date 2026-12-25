import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createAggressiveGridFillAccountingWorkflow } from "./create-grid-fill-accounting-workflow.js"
import { AggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"

test("exposes Aggressive fill-accounting and inventory-basis operations", () => {
  const workflow = createAggressiveGridFillAccountingWorkflow({
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: {},
  })

  assert.equal(typeof workflow.updateAggressiveTradingAccounting, "function")
  assert.equal(typeof workflow.getAggressiveInventoryBasisLedger, "function")
})


test("Aggressive grid invariant failures expose the owner-specific structured error contract", () => {
  const error = new AggressiveStrategyError({
    code: AGGRESSIVE_STRATEGY_ERROR_CODES.FILL_GRID_STATE_MISSING,
    message: "REASON: Aggressive grid BUY fill does not have an initialized grid runtime state",
    context: { marketId: "binance:BTCUSDT" },
  })

  assert.equal(error.name, "AggressiveStrategyError")
  assert.equal(error.code, "HARVESTER_AGGRESSIVE_FILL_GRID_STATE_MISSING")
  assert.equal(error.context.marketId, "binance:BTCUSDT")
  assert.equal(error instanceof TypeError, false)
});
