import assert from "node:assert/strict"
import test from "node:test"
import { resolveGridSubmissionResult } from "./resolve-submission-result.js"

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

test("uses the shared reason as the fallback code and explanation for a deferred Grid submission", () => {
  const result = resolveGridSubmissionResult({
    ok: true,
    data: {
      deferred: true,
      reason: "MARKET_BOOK_STALE",
    },
  })

  assert.deepEqual(result, {
    deferred: true,
    reasonCode: "MARKET_BOOK_STALE",
    reason: "MARKET_BOOK_STALE",
  })
})

test("preserves explicit broker rejection details for Grid", () => {
  const error = Object.assign(new Error("PERCENT_PRICE_BY_SIDE: price filter rejected the order."), {
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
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
      actual.code === "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN" &&
      actual.cause === error &&
      actual.context.brokerErrorCode === error.code &&
      actual.clientOrderId === error.clientOrderId &&
      actual.brokerOrderId === error.brokerOrderId,
  )
})

test("preserves an explicit unknown-outcome marker even without a canonical code", () => {
  const error = Object.assign(new Error("The broker outcome cannot be confirmed."), {
    code: "CUSTOM_SUBMISSION_STATE",
    outcomeUnknown: true,
  })

  assert.throws(
    () => resolveGridSubmissionResult({
      ok: false,
      errors: [error],
    }),
    (actual) => actual.outcomeUnknown === true &&
      actual.code === "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN" &&
      actual.cause === error &&
      actual.context.brokerErrorCode === "CUSTOM_SUBMISSION_STATE",
  )
})

test("retains an unknown outcome when the engine supplies no rejection evidence", () => {
  assert.throws(
    () => resolveGridSubmissionResult({
      ok: false,
    }),
    (error) => error.outcomeUnknown === true &&
      error.code === "HARVESTER_GRID_ORDER_SUBMISSION_OUTCOME_UNKNOWN",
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
