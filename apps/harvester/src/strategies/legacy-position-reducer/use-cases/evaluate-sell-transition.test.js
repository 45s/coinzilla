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


function createProfitableSellInput() {
  return {
    ...input,
    marketPrice: {
      symbol: "ADAUSDT",
      price: "1.2",
    },
    marketMetadata: {
      market: { symbol: "ADAUSDT" },
      tradingRules: {
        constraints: [{
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: { amount: "0.1" },
        }],
      },
    },
  }
}

function createSellSnapshot() {
  return {
    cycleState: {
      cycleId: "cycle-1",
      positionId: "position-1",
    },
    stopState: { status: "RUNNING" },
    planInput: {},
  }
}

test("creates and submits a profitable SELL action through final authorization", async () => {
  const logs = []
  let submittedInput

  const result = await evaluateLegacyPositionReducerSellTransition({
    logger: {
      debug: (record) => logs.push(record),
    },
    input: createProfitableSellInput(),
    snapshot: createSellSnapshot(),
    evaluateSellDecision: () => ({
      decision: {
        outcome: "SUBMIT",
        reasonCode: "PROFITABLE_SELL",
        explanation: "SELL at the planned profitability floor",
      },
      orderIntent: {
        side: "SELL",
        plan: { price: "1.1" },
      },
    }),
    authorizeAction: async () => ({
      ok: true,
      data: { allowed: true },
    }),
    submitOrder: async (submission) => {
      submittedInput = submission
      return {
        ok: true,
        data: { submitted: true },
      }
    },
  })

  assert.equal(result.data.submitted, true)
  assert.equal(submittedInput.action.side, "SELL")
  assert.equal(submittedInput.action.price, "1.2")
  assert.equal(submittedInput.action.positionId, "position-1")
  assert.equal(submittedInput.action.cycleId, "cycle-1")
  assert.ok(logs.some((record) => record.message === "LPR_ORDER_TRACE sell_action.created"))
})

test("returns a decision without an outcome and logs the missing SELL policy result", async () => {
  const logs = []
  const decision = {}
  const result = await evaluateLegacyPositionReducerSellTransition({
    logger: {
      debug: (record) => logs.push(record),
    },
    input,
    snapshot: {},
    evaluateSellDecision: () => decision,
    authorizeAction: async () => ({
      ok: true,
      data: { allowed: true },
    }),
    submitOrder: async () => {
      throw new Error("a missing decision must never submit")
    },
  })

  assert.equal(result, decision)
  assert.ok(logs.some((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.blocked" &&
    record.outcome === "NO_DECISION" &&
    record.reasonCode === "NO_SUBMIT_DECISION",
  ))
})


test("logs SELL policy reason fallbacks when explanation is absent", async (t) => {
  const cases = [
    {
      name: "uses the policy reason",
      decision: {
        decision: {
          outcome: "WAIT",
          reasonCode: "SELL_WAIT",
          reason: "Inventory is not eligible yet",
        },
      },
      expectedReason: "Inventory is not eligible yet",
    },
    {
      name: "uses an explicit fallback when both explanation and reason are absent",
      decision: {
        decision: {
          outcome: "WAIT",
          reasonCode: "SELL_WAIT",
        },
      },
      expectedReason: "The SELL policy returned no executable SELL action.",
    },
  ]

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const logs = []
      const result = await evaluateLegacyPositionReducerSellTransition({
        logger: {
          debug: (record) => logs.push(record),
        },
        input,
        snapshot: {},
        evaluateSellDecision: () => scenario.decision,
        authorizeAction: async () => {
          throw new Error("a blocked SELL must not authorize")
        },
        submitOrder: async () => {
          throw new Error("a blocked SELL must not submit")
        },
      })

      assert.equal(result, scenario.decision)
      const blocked = logs.find((record) =>
        record.message === "LPR_ORDER_TRACE sell_decision.blocked",
      )
      assert.equal(blocked.reason, scenario.expectedReason)
    })
  }
})
