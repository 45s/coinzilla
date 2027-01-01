import assert from "node:assert/strict"
import test from "node:test"
import { resolveGridSubmissionResult } from "./resolve-grid-submission-result.js"

test("preserves the shared submission gate reason and explanation when Grid is deferred", () => {
  const result = resolveGridSubmissionResult({
    ok: true,
    data: {
      deferred: true,
      reasonCode: "MARKET_PRICE_STALE",
      explanation: "REASON: BUY submission blocked because market price timestamp 1000 failed the configured freshness predicate.",
    },
  })

  assert.deepEqual(result, {
    deferred: true,
    reasonCode: "MARKET_PRICE_STALE",
    reason: "REASON: BUY submission blocked because market price timestamp 1000 failed the configured freshness predicate.",
  })
})

test("preserves explicit broker rejection details for Grid", () => {
  const error = Object.assign(new Error("Price filter rejected the order."), {
    code: "PERCENT_PRICE_BY_SIDE",
  })
  const result = resolveGridSubmissionResult({
    ok: false,
    errors: [error],
  })

  assert.equal(result.rejected, true)
  assert.equal(result.error, error)
})

test("keeps unknown Grid submission outcomes terminal and attributable", () => {
  const error = Object.assign(new Error("Submission outcome is unknown."), {
    code: "ORDER_SUBMISSION_OUTCOME_UNKNOWN",
    clientOrderId: "grid-order-1",
    brokerOrderId: "123",
  })

  assert.throws(
    () => resolveGridSubmissionResult({
      ok: false,
      errors: [error],
    }),
    (actual) => actual.outcomeUnknown === true &&
      actual.code === error.code &&
      actual.clientOrderId === error.clientOrderId &&
      actual.brokerOrderId === error.brokerOrderId,
  )
})

test("returns the broker-acknowledged Grid order", () => {
  const order = {
    clientOrderId: "grid-order-2",
    status: "NEW",
  }
  assert.equal(
    resolveGridSubmissionResult({
      ok: true,
      data: {
        submittedOrders: [order],
      },
    }),
    order,
  )
})

test("treats a successful response without an acknowledged Grid order as unknown", () => {
  assert.throws(
    () => resolveGridSubmissionResult({
      ok: true,
      data: {},
    }),
    (error) => error.outcomeUnknown === true,
  )
})
