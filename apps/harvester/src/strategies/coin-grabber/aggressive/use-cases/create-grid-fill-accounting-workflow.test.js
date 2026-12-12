import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createAggressiveGridFillAccountingWorkflow } from "./create-grid-fill-accounting-workflow.js"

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
