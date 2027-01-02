import assert from "node:assert/strict"
import test from "node:test"

import { submitAuthorizedAction } from "./submit-authorized-transition-action.js"

const action = {
  side: "SELL",
  symbol: "ADAUSDT",
}

test("does not submit an action rejected by the final authorization gate", async () => {
  const authorization = {
    ok: true,
    data: {
      allowed: false,
      reasonCode: "AUTHORIZATION_DENIED",
    },
  }
  let submissionCalls = 0

  const result = await submitAuthorizedAction({
    input: {
      symbol: "ADAUSDT",
      marketMetadata: {},
    },
    action,
    lifecycleDecision: { outcome: "SUBMIT" },
    snapshot: {},
    authorizeAction: async () => authorization,
    submitOrder: async () => {
      submissionCalls += 1
      return {
        ok: true,
        data: { submitted: true },
      }
    },
  })

  assert.equal(result, authorization)
  assert.equal(submissionCalls, 0)
})

test("submits only after final authorization succeeds", async () => {
  const submission = {
    ok: true,
    data: {
      submitted: true,
    },
  }
  let submittedInput

  const result = await submitAuthorizedAction({
    input: {
      symbol: "ADAUSDT",
      marketMetadata: { symbol: "ADAUSDT" },
    },
    action,
    lifecycleDecision: { outcome: "SUBMIT" },
    snapshot: {},
    authorizeAction: async () => ({
      ok: true,
      data: { allowed: true },
    }),
    submitOrder: async (input) => {
      submittedInput = input
      return submission
    },
  })

  assert.equal(result, submission)
  assert.equal(submittedInput.action, action)
  assert.equal(submittedInput.marketMetadata.symbol, "ADAUSDT")
})
