import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createAggressiveGridTerminalReconciliationWorkflow } from "./create-grid-terminal-reconciliation-workflow.js"

test("exposes Aggressive grid BUY and SELL terminal-reconciliation operations", () => {
  const workflow = createAggressiveGridTerminalReconciliationWorkflow({
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
    },
    enqueueTransition: (transition) => Promise.resolve().then(transition),
    logger: {},
  })

  assert.equal(typeof workflow.reconcileAggressiveGridBuyOrderTerminal, "function")
  assert.equal(typeof workflow.reconcileAggressiveGridSellOrderTerminal, "function")
})
