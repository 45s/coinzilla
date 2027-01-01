import assert from "node:assert/strict"
import test from "node:test"

import { LegacyPositionReducerSellPolicyEvaluationError } from "../domain/transition-error.js"
import { evaluateLegacyPositionReducerSellTransition } from "./evaluate-sell-transition.js"

const input = {
  symbol: "ADAUSDT",
  marketPrice: { price: "1" },
  marketMetadata: {},
  pairConfig: { minProfit: "0.01" },
}

test("returns a non-submit SELL decision without invoking authorization or submission", async () => {
  const decision = {
    decision: {
      outcome: "WAIT",
      reasonCode: "NO_ELIGIBLE_SELL",
      explanation: "No SELL is eligible",
    },
  }
  let authorizationCalls = 0
  let submissionCalls = 0

  const result = await evaluateLegacyPositionReducerSellTransition({
    input,
    snapshot: {
      cycleState: { cycleId: "cycle-1" },
      stopState: { status: "RUNNING" },
      planInput: {},
    },
    evaluateSellDecision: () => decision,
    authorizeAction: async () => {
      authorizationCalls += 1
      return {
        ok: true,
        data: { allowed: true },
      }
    },
    submitOrder: async () => {
      submissionCalls += 1
      return {
        ok: true,
        data: { submitted: true },
      }
    },
  })

  assert.equal(result, decision)
  assert.equal(authorizationCalls, 0)
  assert.equal(submissionCalls, 0)
})

test("wraps SELL policy exceptions with the typed LPR policy error", async () => {
  const cause = new Error("policy failure")

  await assert.rejects(
    evaluateLegacyPositionReducerSellTransition({
      input,
      snapshot: {},
      evaluateSellDecision: () => {
        throw cause
      },
      authorizeAction: async () => ({
        ok: true,
        data: { allowed: true },
      }),
      submitOrder: async () => ({
        ok: true,
        data: { submitted: true },
      }),
    }),
    (error) => {
      assert.ok(error instanceof LegacyPositionReducerSellPolicyEvaluationError)
      assert.equal(error.cause, cause)
      assert.equal(error.context.marketSymbol, "ADAUSDT")
      return true
    },
  )
})
