import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createAggressiveLatestTransitionEvaluator } from "./create-latest-transition-evaluator.js"

nodeTest("skips symbols without an enabled Aggressive execution route", async () => {
  const evaluate = createAggressiveLatestTransitionEvaluator({
    aggressivePairs: {},
  })

  const result = await evaluate({
    symbol: "ADAUSDT",
  })

  assert.equal(result.data.skipped, true, "A symbol without an Aggressive route must not be evaluated")
  assert.equal(result.data.reason, "NO_AGGRESSIVE_EXECUTION_ROUTE", "The skip must identify the missing route")
})

nodeTest("rejects an Aggressive route that overlaps a Conservative market", async () => {
  const evaluate = createAggressiveLatestTransitionEvaluator({
    aggressivePairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
  })

  const result = await evaluate({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false, "Overlapping strategy execution routes must be rejected")
})
