import assert from "node:assert/strict"
import test from "node:test"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "./submission-failure-handling.js"

test("classifies a definite post-only rejection without authorizing a filter refresh", () => {
  const order = { type: "LIMIT_MAKER" }
  assert.deepEqual(
    classifySubmissionFailure({
      order,
      error: { code: "POST_ONLY_WOULD_TAKE" },
    }),
    {
      definitePostOnlyRejection: true,
      definiteFilterRejection: false,
      definiteRejection: true,
    },
    "A LIMIT_MAKER post-only rejection is definite but must not be classified as an exchange-filter refresh signal.",
  )
})

test("classifies a known-outcome exchange-filter rejection as refreshable", () => {
  assert.deepEqual(
    classifySubmissionFailure({
      order: { type: "LIMIT_MAKER" },
      error: {
        code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
        outcomeUnknown: false,
      },
    }),
    {
      definitePostOnlyRejection: false,
      definiteFilterRejection: true,
      definiteRejection: true,
    },
    "A known-outcome exchange-filter rejection must be classified as definite and authorize one refresh.",
  )
})

test("does not classify an exchange-filter rejection with unknown outcome as definite", () => {
  assert.deepEqual(
    classifySubmissionFailure({
      order: { type: "LIMIT_MAKER" },
      error: {
        code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
        outcomeUnknown: true,
      },
    }),
    {
      definitePostOnlyRejection: false,
      definiteFilterRejection: false,
      definiteRejection: false,
    },
    "An exchange-filter error with an unknown outcome must not authorize refresh or order replacement.",
  )
})

test("does not classify an unknown post-only rejection as definite", () => {
  assert.deepEqual(
    classifySubmissionFailure({
      order: { type: "LIMIT_MAKER" },
      error: {
        code: "POST_ONLY_WOULD_TAKE",
        outcomeUnknown: true,
      },
    }),
    {
      definitePostOnlyRejection: false,
      definiteFilterRejection: false,
      definiteRejection: false,
    },
    "An explicitly unknown post-only submission outcome must not be treated as a definite rejection.",
  )
})

test("does not classify a transport timeout as a definite filter rejection", () => {
  assert.deepEqual(
    classifySubmissionFailure({
      order: { type: "LIMIT_MAKER" },
      error: {
        code: "NETWORK_TIMEOUT",
        outcomeUnknown: true,
      },
    }),
    {
      definitePostOnlyRejection: false,
      definiteFilterRejection: false,
      definiteRejection: false,
    },
    "A transport timeout with an unknown outcome must remain on the reconciliation path.",
  )
})

test("refreshes only the rejected market through the injected production cache", async () => {
  const calls = []
  const pauses = []
  await refreshFiltersAfterDefiniteBrokerRejection({
    order: {
      market: {
        symbol: "DOGEUSDT",
      },
    },
    pairs: {
      DOGEUSDT: {
        minProfit: 0.01,
      },
    },
    getCurrentMarketMetadata: ({ symbol }) => ({
      market: {
        symbol,
      },
    }),
    refreshMarketMetadata: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: {
          market: {
            symbol: input.symbol,
          },
          metadataVersion: 1,
        },
      }
    },
    pause: async (input) => {
      pauses.push(input)
      return { ok: true,
      data: { status: "COMPLETE" } }
    },
  })
  assert.deepEqual(calls, [{
    symbol: "DOGEUSDT",
    pairConfig: {
      minProfit: 0.01,
    },
    metadata: {
      market: {
        symbol: "DOGEUSDT",
      },
    },
    force: true,
  }], "The rejection handler must force one metadata refresh scoped to the rejected symbol with its current config and metadata.")
  assert.deepEqual(pauses, [], "A successful validated filter refresh must not pause the market.")
})

test("a failed rejection-triggered refresh pauses the affected market", async () => {
  const pauses = []
  await refreshFiltersAfterDefiniteBrokerRejection({
    order: {
      market: {
        symbol: "DOGEUSDT",
      },
    },
    pairs: {
      DOGEUSDT: {},
    },
    getCurrentMarketMetadata: () => ({
      market: {
        symbol: "DOGEUSDT",
      },
    }),
    refreshMarketMetadata: async () => ({
      ok: false,
      errors: [new Error("metadata unavailable")],
    }),
    pause: async (input) => {
      pauses.push(input)
      return { ok: true,
      data: { status: "COMPLETE" } }
    },
  })
  assert.equal(pauses.length, 1, "A failed rejection-triggered refresh must pause exactly the affected market once.")
  assert.equal(pauses[0].symbol, "DOGEUSDT", "The refresh failure pause must be scoped to the rejected DOGEUSDT market.")
  assert.equal(pauses[0].reason, "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED", "The pause reason must identify the failed rejection-triggered filter refresh.")
})


test("pauses the rejected market when the exchange-filter refresh throws", async () => {
  const refreshError = new Error("Exchange metadata request threw")
  const pauses = []
  const result = await refreshFiltersAfterDefiniteBrokerRejection({
    order: { market: { symbol: "ADAUSDT" } },
    pairs: { ADAUSDT: { baseAsset: "ADA",
    quoteAsset: "USDT" } },
    getCurrentMarketMetadata: () => ({ market: { symbol: "ADAUSDT" } }),
    refreshMarketMetadata: async () => {
      throw refreshError
    },
    pause: async (input) => {
      pauses.push(input)
      return { ok: true,
      data: { status: "COMPLETE" } }
    },
  })

  assert.equal(result.ok, false,
    "A thrown filter refresh must remain a failed refresh even when the market pause succeeds.")
  assert.equal(result.errors[0], refreshError,
    "The original thrown filter-refresh error must remain available for diagnostics.")
  assert.deepEqual(pauses, [{
    symbol: "ADAUSDT",
    reason: "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED",
    error: refreshError,
  }], "A thrown refresh must pause only the rejected market before returning failure.")
})

test("fails closed when market pause is not acknowledged after a thrown filter refresh", async () => {
  const refreshError = new Error("Exchange metadata request threw")
  const pauseError = new Error("Market pause was not acknowledged")
  await assert.rejects(
    refreshFiltersAfterDefiniteBrokerRejection({
      order: { market: { symbol: "ADAUSDT" } },
      pairs: { ADAUSDT: { baseAsset: "ADA",
      quoteAsset: "USDT" } },
      getCurrentMarketMetadata: () => ({ market: { symbol: "ADAUSDT" } }),
      refreshMarketMetadata: async () => {
        throw refreshError
      },
      pause: async () => ({ ok: false,
      errors: [pauseError] }),
    }),
    (error) => error === pauseError,
    "A thrown refresh followed by an unacknowledged pause must propagate the pause error for durable STOP.",
  )
})

test("fails closed when the affected market pause is not acknowledged after filter refresh failure", async () => {
  const pauseError = new Error("Durable market pause failed")
  await assert.rejects(
    refreshFiltersAfterDefiniteBrokerRejection({
      order: { market: { symbol: "DOGEUSDT" } },
      pairs: { DOGEUSDT: {} },
      getCurrentMarketMetadata: () => ({ market: { symbol: "DOGEUSDT" } }),
      refreshMarketMetadata: async () => ({
        ok: false,
        errors: [new Error("metadata unavailable")],
      }),
      pause: async () => ({
        ok: false,
        errors: [pauseError],
      }),
    }),
    (error) => error === pauseError,
    "A failed durable market pause must propagate its error so the LPR caller can latch account STOP.",
  )
})

test("rejects an incomplete definite-rejection refresh contract", async () => {
  await assert.rejects(
    refreshFiltersAfterDefiniteBrokerRejection({
      order: {
        market: {
          symbol: "DOGEUSDT",
        },
      },
      pairs: {},
    }),
    TypeError,
    "The refresh policy must reject a missing cache and pause-handler dependency before attempting broker work.",
  )
})
