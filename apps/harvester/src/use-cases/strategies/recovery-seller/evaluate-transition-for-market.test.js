import assert from "node:assert/strict"
import nodeTest from "node:test"
import { evaluateLegacyPositionReducerTransitionForMarket } from "./evaluate-transition-for-market.js"

nodeTest("returns the Conservative result unchanged when the market has no Legacy Position Reducer route", async () => {
  const conservativeResult = {
    ok: true,
    data: {
      submittedOrders: [],
    },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {},
    },
    options: {
      symbol: "ADAUSDT",
    },
    conservativeResult,
  })

  assert.equal(result, conservativeResult, "A market without an RS route must preserve the Conservative result")
})

nodeTest("combines a successful Legacy Position Reducer result for its explicitly owned market", async () => {
  const calls = []
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        RSUSDT: {
          enabled: true,
        },
      },
      evaluateLegacyPositionReducerTransition: async (options) => {
        calls.push(options)
        return {
          ok: true,
          data: {
            submitted: true,
          },
        }
      },
    },
    options: {
      symbol: "RSUSDT",
    },
    conservativeResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })

  assert.equal(calls.length, 1, "The RS evaluator must run once for its explicitly owned market")
  assert.equal(result.data.legacyPositionReducer.submitted, true, "The combined result must retain the RS result")
})
