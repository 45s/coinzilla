import assert from "node:assert/strict"
import test from "node:test"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "./submission-failure-handling.js"

test("only a known definite exchange-filter rejection authorizes a metadata refresh", () => {
  const order = {
    type: "LIMIT_MAKER",
  }
  assert.deepEqual(
    classifySubmissionFailure({
      order,
      error: {
        code: "POST_ONLY_WOULD_TAKE",
      },
    }),
    {
      definitePostOnlyRejection: true,
      definiteFilterRejection: false,
      definiteRejection: true,
    },
  )
  assert.deepEqual(
    classifySubmissionFailure({
      order,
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
  )
  assert.deepEqual(
    classifySubmissionFailure({
      order,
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
  )
  assert.deepEqual(
    classifySubmissionFailure({
      order,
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
    pause: async (input) => pauses.push(input),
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
  }])
  assert.deepEqual(pauses, [])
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
    pause: async (input) => pauses.push(input),
  })
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].symbol, "DOGEUSDT")
  assert.equal(pauses[0].reason, "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED")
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
  )
})
