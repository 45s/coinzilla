import assert from "node:assert/strict"
import test from "node:test"

import { evaluateLegacyPositionReducerBuyTransition } from "./evaluate-buy-transition.js"

test("returns a non-submit BUY decision without invoking authorization or submission", async () => {
  const decision = {
    decision: {
      outcome: "WAIT",
      reasonCode: "MARKET_PAUSED",
      explanation: "Market is paused",
    },
  }
  let authorizationCalls = 0
  let submissionCalls = 0
  let policyInput

  const result = await evaluateLegacyPositionReducerBuyTransition({
    input: {
      symbol: "ADAUSDT",
      marketPrice: { price: "1" },
      marketMetadata: { symbol: "ADAUSDT" },
      pairConfig: { investmentLimit: "100" },
    },
    snapshot: {
      strategyStopped: false,
      buyAdmissionBlocked: false,
    },
    evaluateBuyDecision: (input) => {
      policyInput = input
      return decision
    },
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
  assert.equal(policyInput.strategyStopped, false)
  assert.equal(policyInput.marketPrice.price, "1")
  assert.equal(authorizationCalls, 0)
  assert.equal(submissionCalls, 0)
})

test("fails closed when the BUY policy returns an incomplete submit action", async () => {
  await assert.rejects(
    evaluateLegacyPositionReducerBuyTransition({
      input: {
        symbol: "ADAUSDT",
        marketPrice: { price: "1" },
        marketMetadata: {},
        pairConfig: {},
      },
      snapshot: {},
      evaluateBuyDecision: () => ({
        decision: { outcome: "SUBMIT" },
        action: { side: "SELL" },
      }),
      authorizeAction: async () => ({
        ok: true,
        data: { allowed: true },
      }),
      submitOrder: async () => ({
        ok: true,
        data: { submitted: true },
      }),
    }),
    /incomplete order action/,
  )
})
