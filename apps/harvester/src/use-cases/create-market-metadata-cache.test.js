import assert from "node:assert/strict"
import nodeTest from "node:test"

import {
  createMarketMetadataCache,
} from "./create-market-metadata-cache.js"
import {
  MARKET_METADATA_REFRESH_ERROR_CODES,
  MarketMetadataRefreshError,
} from "./market-metadata-refresh-error.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-market-metadata-cache.test.js] ${name}`, ...testArgs)
}

function makeMetadata({ symbol = "DOGEUSDT", version = 0, metadataCapturedAt = null } = {}) {
  return {
    market: {
      id: `binance:${symbol}`,
      symbol,
    },
    version,
    metadataCapturedAt,
  }
}

function makeCache({ getSymbolFilters, now = () => 1_000 } = {}) {
  return createMarketMetadataCache({
    getMarketMetadata: ({ symbol } = {}) => makeMetadata({
      symbol,
      metadataCapturedAt: now(),
    }),
    getSymbolFilters,
    validateMarketMetadata: ({ marketMetadata }) => marketMetadata,
    now,
  })
}

test("reuses startup filters without time-based exchange requests until an explicit rejection refresh", async () => {
  let refreshCount = 0
  const symbol = "DOGEUSDT"
  const cache = makeCache({
    getSymbolFilters: async ({ symbol: requestedSymbol }) => ({
      ok: true,
      data: makeMetadata({
        symbol: requestedSymbol,
        version: ++refreshCount,
      }),
    }),
  })
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })

  const firstEvaluation = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })
  const laterEvaluation = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })

  assert.equal(firstEvaluation.ok, true, "The startup metadata snapshot must be usable without another exchange request.")
  assert.equal(firstEvaluation.data.version, 0, "The first evaluation must use the startup filter snapshot.")
  assert.equal(laterEvaluation.data.version, 0, "Elapsed time must not invalidate the startup filter snapshot.")
  assert.equal(refreshCount, 0, "Normal evaluations must not call the broker for exchange filters.")

  const rejectedOrderRefresh = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
    force: true,
  })
  const subsequentEvaluation = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })

  assert.equal(rejectedOrderRefresh.ok, true, "A definite broker filter rejection may request one explicit refresh.")
  assert.equal(rejectedOrderRefresh.data.version, 1, "The explicit refresh must replace startup metadata with current filters.")
  assert.equal(subsequentEvaluation.data.version, 1, "Subsequent evaluations must reuse the newly validated filters.")
  assert.equal(refreshCount, 1, "Only the explicit rejection-triggered refresh may call the broker.")
})

test("refreshes only the rejected symbol and leaves other startup snapshots untouched", async () => {
  let refreshCount = 0
  const cache = makeCache({
    getSymbolFilters: async ({ symbol }) => ({
      ok: true,
      data: makeMetadata({
        symbol,
        version: ++refreshCount,
      }),
    }),
  })
  const dogeMetadata = cache.getCurrentMarketMetadata({ symbol: "DOGEUSDT" })

  const refreshed = await cache.refreshMarketMetadata({
    symbol: "DOGEUSDT",
    pairConfig: {},
    metadata: dogeMetadata,
    force: true,
  })
  const dogeCurrent = cache.getCurrentMarketMetadata({ symbol: "DOGEUSDT" })
  const zroCurrent = cache.getCurrentMarketMetadata({ symbol: "ZROUSDT" })

  assert.equal(refreshed.ok, true, "A rejection-triggered refresh must validate the affected market.")
  assert.equal(dogeCurrent.version, 1, "The rejected market must receive its refreshed filters.")
  assert.equal(zroCurrent.version, 0, "An unrelated market must keep its startup filter snapshot.")
  assert.equal(refreshCount, 1, "Refreshing one rejected market must not fetch filters for another market.")
})

test("coalesces concurrent rejection-triggered refreshes for the same symbol", async () => {
  let resolveFilters
  let exchangeFilterReads = 0
  const cache = makeCache({
    getSymbolFilters: async () => {
      exchangeFilterReads += 1
      return new Promise((resolve) => {
        resolveFilters = resolve
      })
    },
  })
  const symbol = "DOGEUSDT"
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })
  const firstRefresh = cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
    force: true,
  })
  const concurrentRefresh = cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
    force: true,
  })

  assert.equal(exchangeFilterReads, 1, "Concurrent rejection signals for one symbol must share one broker filter request.")
  resolveFilters({
    ok: true,
    data: makeMetadata({
      symbol,
      version: 1,
    }),
  })
  const [firstResult, concurrentResult] = await Promise.all([firstRefresh, concurrentRefresh])

  assert.equal(firstResult.ok, true, "The first rejection-triggered refresh must complete with validated metadata.")
  assert.equal(concurrentResult.ok, true, "A concurrent rejection signal must receive the shared refresh result.")
  assert.equal(firstResult.data.version, 1, "The shared refresh must publish the current filter version.")
  assert.equal(concurrentResult.data.version, 1, "All concurrent callers must observe the same validated filter version.")
  assert.equal(exchangeFilterReads, 1, "A concurrent refresh must not cause an extra exchange API call.")
})

test("retains the last validated snapshot and reports failure when rejection-triggered refresh is unavailable", async () => {
  let unavailable = false
  const refreshError = new Error("exchange filters unavailable")
  const cache = makeCache({
    getSymbolFilters: async ({ symbol }) => {
      if (unavailable) {
        return {
          ok: false,
          errors: [refreshError],
        }
      }
      return {
        ok: true,
        data: makeMetadata({
          symbol,
          version: 1,
        }),
      }
    },
  })
  const symbol = "DOGEUSDT"
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })
  const first = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
    force: true,
  })
  unavailable = true

  const failed = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: first.data,
    force: true,
  })

  assert.equal(first.ok, true, "The first explicit refresh must accept valid exchange metadata.")
  assert.equal(failed.ok, false, "A failed explicit refresh must not be reported as a successful metadata read.")
  assert.ok(failed.errors[0] instanceof MarketMetadataRefreshError, "A refresh failure must use the typed market metadata error.")
  assert.equal(failed.errors[0].code, MARKET_METADATA_REFRESH_ERROR_CODES.EXCHANGE_FILTERS_UNAVAILABLE, "A refresh failure must expose its stable diagnostic code.")
  assert.equal(failed.errors[0].cause, refreshError, "A refresh failure must preserve the original exchange error as its cause.")
  assert.deepEqual(failed.errors[0].context, { symbol }, "A refresh failure must identify the affected market safely.")
  assert.equal(cache.getCurrentMarketMetadata({ symbol }).version, 1, "Failed refresh must not replace the last validated cache entry.")
})

test("rejects a rejection-triggered filter snapshot for a different market", async () => {
  const symbol = "DOGEUSDT"
  const cache = makeCache({
    getSymbolFilters: async () => ({
      ok: true,
      data: makeMetadata({
        symbol: "ZROUSDT",
        version: 2,
      }),
    }),
  })
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })

  const result = await cache.refreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
    force: true,
  })

  assert.equal(result.ok, false, "Metadata for another market must be rejected.")
  assert.match(result.errors[0].message, /does not match the active market/, "The error must identify the market identity mismatch.")
  assert.equal(result.errors[0].code, MARKET_METADATA_REFRESH_ERROR_CODES.MARKET_IDENTITY_MISMATCH, "A wrong-market response must expose its stable diagnostic code.")
  assert.equal(cache.getCurrentMarketMetadata({ symbol }).version, 0, "A wrong-market response must not replace the startup metadata fallback.")
})


test("refreshes stale recovery metadata at the freshness boundary and reuses the refreshed capture", async () => {
  let now = 1_000
  let exchangeFilterReads = 0
  const symbol = "DOGEUSDT"
  const cache = makeCache({
    now: () => now,
    getSymbolFilters: async ({ symbol: requestedSymbol }) => ({
      ok: true,
      data: makeMetadata({
        symbol: requestedSymbol,
        version: ++exchangeFilterReads,
      }),
    }),
  })
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })
  const initiallyFresh = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })
  assert.equal(initiallyFresh.ok, true)
  assert.equal(exchangeFilterReads, 0, "A startup capture inside the 30-second recovery freshness window must be reused.")

  now += 30_001
  const refreshed = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })
  assert.equal(refreshed.ok, true, "Expired exchange filters must be refreshed before recovery SELL/dust evaluation.")
  assert.equal(refreshed.data.version, 1)
  assert.equal(refreshed.data.metadataCapturedAt, now, "The refreshed snapshot must record its verified capture time.")
  const reused = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
  })
  assert.equal(reused.ok, true)
  assert.equal(reused.data.version, 1)
  assert.equal(exchangeFilterReads, 1, "Fresh metadata must be reused without a second exchange request.")
})

test("refreshes metadata when its capture timestamp is missing and fails closed on an unprovable clock", async () => {
  let now = 5_000
  let exchangeFilterReads = 0
  const symbol = "DOGEUSDT"
  const cache = createMarketMetadataCache({
    getMarketMetadata: ({ symbol: requestedSymbol } = {}) => makeMetadata({
      symbol: requestedSymbol,
      metadataCapturedAt: undefined,
    }),
    getSymbolFilters: async ({ symbol: requestedSymbol }) => ({
      ok: true,
      data: makeMetadata({
        symbol: requestedSymbol,
        version: ++exchangeFilterReads,
      }),
    }),
    validateMarketMetadata: ({ marketMetadata }) => marketMetadata,
    now: () => now,
  })
  const missingCapture = cache.getCurrentMarketMetadata({ symbol })
  const refreshed = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: missingCapture,
  })
  assert.equal(refreshed.ok, true, "Missing capture time must force a fresh exchange metadata read.")
  assert.equal(exchangeFilterReads, 1)

  const futureCapture = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: {
      ...refreshed.data,
      metadataCapturedAt: now + 1,
    },
  })
  assert.equal(futureCapture.ok, false, "A future capture timestamp must not be accepted as fresh.")
  assert.equal(futureCapture.errors[0].code, MARKET_METADATA_REFRESH_ERROR_CODES.CLOCK_MOVED_BACKWARDS)

  now = Number.NaN
  const unknownClock = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
  })
  assert.equal(unknownClock.ok, false, "An invalid local clock must not establish metadata freshness.")
  assert.equal(unknownClock.errors[0].code, MARKET_METADATA_REFRESH_ERROR_CODES.CLOCK_MOVED_BACKWARDS)
})

test("fails closed when stale recovery metadata cannot be refreshed and retains the old snapshot only for diagnostics", async () => {
  let now = 1_000
  const exchangeError = new Error("exchange metadata unavailable")
  const symbol = "DOGEUSDT"
  const cache = makeCache({
    now: () => now,
    getSymbolFilters: async () => ({
      ok: false,
      errors: [exchangeError],
    }),
  })
  const startupMetadata = cache.getCurrentMarketMetadata({ symbol })
  now += 30_001
  const failed = await cache.ensureFreshMarketMetadata({
    symbol,
    pairConfig: {},
    metadata: startupMetadata,
  })
  assert.equal(failed.ok, false, "Stale metadata must not be treated as usable after refresh failure.")
  assert.equal(failed.errors[0].code, MARKET_METADATA_REFRESH_ERROR_CODES.EXCHANGE_FILTERS_UNAVAILABLE)
  assert.equal(failed.errors[0].cause, exchangeError)
  assert.equal(cache.getCurrentMarketMetadata({ symbol }).version, 0, "The last validated snapshot remains available for diagnostics, not as a successful freshness result.")
})
