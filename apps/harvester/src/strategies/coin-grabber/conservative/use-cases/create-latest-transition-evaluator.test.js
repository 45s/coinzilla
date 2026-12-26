import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createConservativeLatestTransitionEvaluator } from "./create-latest-transition-evaluator.js"

nodeTest("honors the shutdown BUY gate before evaluating Conservative policy", async () => {
  let evaluations = 0
  const evaluate = createConservativeLatestTransitionEvaluator({
    state: {
      shutdownBuyGate: true,
      paused: new Set(),
      deferredEvaluations: new Set(),
    },
    hasBlockingOpenOrdersForSymbol: () => false,
    isStopping: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    strategyPolicy: {
      evaluate: () => {
        evaluations += 1
        return { actions: [] }
      },
    },
  })

  const result = await evaluate({
    symbol: "ADAUSDT",
  })

  assert.equal(result.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE", "The strategy evaluator must preserve the shutdown gate")
  assert.equal(evaluations, 0, "The strategy policy must not execute behind the shutdown BUY gate")
})
