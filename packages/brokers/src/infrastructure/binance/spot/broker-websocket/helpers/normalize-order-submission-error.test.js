import assert from "node:assert/strict"
import test from "node:test"
import { normalizeBinanceOrderSubmissionError } from "./normalize-order-submission-error.js"

test("maps a dispatched definite filter rejection to the shared exchange-neutral code", () => {
  const error = Object.assign(new Error("Filter failure: PERCENT_PRICE_BY_SIDE"), {
    code: -1013,
  })
  const normalized = normalizeBinanceOrderSubmissionError({
    error,
    order: {
      symbol: "ARBUSDT",
      clientOrderId: "client-1",
    },
    requestDispatched: true,
  })

  assert.notEqual(normalized, error)
  assert.equal(normalized.code, "DEFINITE_EXCHANGE_FILTER_REJECTED")
  assert.equal(normalized.cause, error)
  assert.equal(normalized.outcomeUnknown, false)
  assert.deepEqual(normalized.context, {
    provider: "binance",
    clientOrderId: "client-1",
    symbol: "ARBUSDT",
  })
})

test("maps only LIMIT_MAKER immediate-match rejection to the shared post-only code", () => {
  const error = Object.assign(new Error("Order would immediately match and take."), {
    code: -2010,
  })
  const normalized = normalizeBinanceOrderSubmissionError({
    error,
    order: {
      symbol: "BTCUSDT",
      type: "LIMIT_MAKER",
    },
    requestDispatched: true,
  })

  assert.equal(normalized.code, "POST_ONLY_WOULD_TAKE")
  assert.equal(normalized.cause, error)
})

test("preserves unknown filter outcomes and unrelated provider errors unchanged", () => {
  const unknown = Object.assign(new Error("Filter failure: PERCENT_PRICE_BY_SIDE"), {
    code: -1013,
    outcomeUnknown: true,
  })
  const unrelated = Object.assign(new Error("Invalid request"), {
    code: -1013,
  })
  const ambiguousHttpError = Object.assign(new Error("Filter failure: PERCENT_PRICE_BY_SIDE"), {
    code: -1013,
    status: 503,
  })

  assert.equal(normalizeBinanceOrderSubmissionError({
    error: unknown,
    order: { symbol: "BTCUSDT" },
    requestDispatched: true,
  }), unknown)
  assert.equal(normalizeBinanceOrderSubmissionError({
    error: unrelated,
    order: { symbol: "BTCUSDT" },
    requestDispatched: true,
  }), unrelated)
  assert.equal(normalizeBinanceOrderSubmissionError({
    error: unrelated,
    order: { symbol: "BTCUSDT" },
    requestDispatched: false,
  }), unrelated)
  assert.equal(normalizeBinanceOrderSubmissionError({
    error: ambiguousHttpError,
    order: { symbol: "BTCUSDT" },
    requestDispatched: true,
  }), ambiguousHttpError)
})

test("does not map post-only-shaped errors for other order types", () => {
  const error = Object.assign(new Error("Order would immediately match and take."), {
    code: -2010,
  })
  assert.equal(normalizeBinanceOrderSubmissionError({
    error,
    order: {
      symbol: "BTCUSDT",
      type: "LIMIT",
    },
    requestDispatched: true,
  }), error)
})
