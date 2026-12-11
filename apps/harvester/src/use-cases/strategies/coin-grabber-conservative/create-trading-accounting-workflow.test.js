import assert from "node:assert/strict"
import test from "node:test"
import { createTradingAccountingWorkflow } from "./create-trading-accounting-workflow.js"

test("exposes account-serialized Conservative accounting operations", () => {
  const workflow = createTradingAccountingWorkflow({
    state: {
      portfolio: {},
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    collectThirdAssetCommissions: () => new Map(),
    captureThirdAssetCommissionBaselines: async () => undefined,
    logger: {},
  })

  assert.equal(typeof workflow.updateTradingAccounting, "function")
  assert.equal(workflow.updatePortfolio, workflow.updateTradingAccounting)
})
