import assert from "node:assert/strict"
import test from "node:test"
import { createLegacyPositionReducerSubmissionRejectionHandler } from "./create-submission-rejection-handler.js"

test("handles a definite LPR SELL filter rejection only after durable cleanup", () => {
  const handle = createLegacyPositionReducerSubmissionRejectionHandler()
  const order = {
    side: "SELL",
    clientOrderId: "lpr-sell-1",
  }
  const result = handle({
    order,
    ownership: {
      strategyId: "legacy-position-reducer",
    },
    errors: [{
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
      message: "filter rejected",
    }],
    outcome: "REJECTED",
    failureHandlingResult: {
      ok: true,
      data: {
        removed: true,
        released: true,
      },
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.rejected, true)
  assert.equal(result.data.reasonCode, "DEFINITE_EXCHANGE_FILTER_REJECTED")
  assert.equal(result.data.clientOrderId, "lpr-sell-1")
})

test("does not handle other strategies, ambiguous outcomes, or incomplete cleanup", () => {
  const handle = createLegacyPositionReducerSubmissionRejectionHandler()
  const base = {
    order: {
      side: "SELL",
      clientOrderId: "lpr-sell-2",
    },
    ownership: {
      strategyId: "legacy-position-reducer",
    },
    errors: [{
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    }],
    outcome: "REJECTED",
    failureHandlingResult: {
      ok: true,
      data: {
        removed: true,
        released: true,
      },
    },
  }
  assert.equal(
    handle({
      ...base,
      ownership: {
        strategyId: "CG_coinGrabber",
      },
    }),
    undefined,
  )
  assert.equal(
    handle({
      ...base,
      outcome: "REJECTED_OR_UNKNOWN",
    }),
    undefined,
  )
  assert.equal(handle({
    ...base,
    failureHandlingResult: {
      ok: true,
      data: {
        removed: true,
        released: false,
      },
    },
  }), undefined)
})
