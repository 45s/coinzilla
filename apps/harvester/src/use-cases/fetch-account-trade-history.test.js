import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { fetchAccountTradeHistory } from "./fetch-account-trade-history.js"

const baseAsset = new Asset({ id: "btc",
code: "BTC" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "BTCUSDT",
baseAsset,
quoteAsset })
const otherMarket = new Market({
  venue: "binance",
  symbol: "ETHUSDT",
  baseAsset: new Asset({ id: "eth",
code: "ETH" }),
  quoteAsset,
})

const makeFill = (input = {}) => {
  const fillMarket = input.market ?? market
  const { tradeId } = input
  const executedAt = Object.hasOwn(input, "executedAt") ? input.executedAt : 100
  return new Fill({
  tradeId: String(tradeId),
  brokerOrderId: "9001",
  market: fillMarket,
  side: "BUY",
  price: new Money({ amount: "100",
asset: fillMarket.quoteAsset }),
  quantity: new Quantity({ amount: "0.1",
asset: fillMarket.baseAsset }),
  quoteQuantity: new Money({ amount: "10",
asset: fillMarket.quoteAsset }),
  liquidityRole: "MAKER",
  executedAt,
  commissions: [],
  commissionStatus: "COMPLETE",
  })
}

test("paginates each market from the durable baseline with strictly advancing trade IDs", async () => {
  const fills = [makeFill({ tradeId: 1 }), makeFill({ tradeId: 2 }), makeFill({ tradeId: 3 })]
  const calls = []
  const sleeps = []
  const broker = {
    getFills: async (query) => {
      calls.push(query)
      if (query.fromId === undefined) {return { ok: true,
data: fills.slice(0, 2) }}
      if (query.fromId === 3) {return { ok: true,
data: fills.slice(2) }}
      return { ok: true,
data: [] }
    },
  }

  const result = await fetchAccountTradeHistory({
    broker,
    markets: [market],
    startTime: 50,
    limit: 2,
    requestDelayMs: 5,
    sleep: async (input) => sleeps.push(input),
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.fills, fills)
  assert.equal(result.data.marketsChecked, 1)
  assert.equal(result.data.pagesChecked, 2)
  assert.equal(result.data.historyPagesComplete, true)
  assert.equal(result.data.marketHistoryPagesComplete, true)
  assert.equal(result.data.historyScope, "MARKET")
  assert.deepEqual(result.data.marketsQueried, ["BTCUSDT"])
  assert.equal(result.data.historyStartTime, 50)
  assert.equal(result.data.marketUniverseComplete, false)
  assert.equal(result.data.complete, false)
  assert.deepEqual(calls, [
    { symbol: "BTCUSDT",
limit: 2,
startTime: 50 },
    { symbol: "BTCUSDT",
limit: 2,
fromId: 3 },
  ])
  assert.deepEqual(sleeps, [{ durationMs: 5 }])
})

test("enumerates every supplied market and does not claim the universe is complete by default", async () => {
  const calls = []
  const broker = {
    getFills: async (query) => {
      calls.push(query)
      return { ok: true,
data: [] }
    },
  }
  const result = await fetchAccountTradeHistory({
    broker,
    markets: [market, otherMarket],
    startTime: 50,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.marketsChecked, 2)
  assert.equal(result.data.marketHistoryPagesComplete, true)
  assert.equal(result.data.historyScope, "MARKETS")
  assert.equal(result.data.marketUniverseComplete, false)
  assert.equal(result.data.complete, false)
  assert.deepEqual(calls, [
    { symbol: "BTCUSDT",
limit: 1000,
startTime: 50 },
    { symbol: "ETHUSDT",
limit: 1000,
startTime: 50 },
  ])
})

test("fails closed while preserving the original broker error code and cause", async () => {
  const providerError = Object.assign(new Error("rate limit"), { code: -1003 })
  const result = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: false,
errors: [providerError] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, false, "A failed Binance history request must never produce a complete history result.")
  assert.match(result.errors[0].message, /Unable to fetch complete account trade history/, "The public failure must identify the affected history operation.")
  assert.equal(result.errors[0].code, -1003, "The original numeric Binance API code must survive the history adapter.")
  assert.equal(result.errors[0].cause, providerError, "The original provider error must remain available as the causal error.")

  const unclassifiedError = new Error("history unavailable")
  const unclassifiedResult = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: false,
errors: [unclassifiedError] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })
  assert.equal(unclassifiedResult.ok, false, "A provider failure without a numeric code must still fail closed.")
  assert.equal(unclassifiedResult.errors[0].code, undefined, "The adapter must not invent a provider error code.")
  assert.equal(unclassifiedResult.errors[0].cause, unclassifiedError, "The original unclassified provider error must remain the cause.")

  const missingErrorResult = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: false }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })
  assert.equal(missingErrorResult.ok, false, "A failed page with no error details must remain unavailable.")
  assert.match(missingErrorResult.errors[0].message, /Unable to fetch complete account trade history for BTCUSDT$/, "The adapter must identify the market even when the broker omits error details.")
})

test("rejects non-canonical, wrong-market, and duplicate fill records", async () => {
  const invalid = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [{}] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })
  assert.equal(invalid.ok, false)
  assert.match(invalid.errors[0].message, /non-canonical or wrong-market/)

  const wrongMarket = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [makeFill({ market: otherMarket,
tradeId: 1 })] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })
  assert.equal(wrongMarket.ok, false)

  const duplicate = makeFill({ tradeId: 1 })
  const duplicateResult = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [duplicate, duplicate] }) },
    markets: [market],
    startTime: 50,
    limit: 2,
    requestDelayMs: 0,
  })
  assert.equal(duplicateResult.ok, false)
  assert.match(duplicateResult.errors[0].message, /cursor did not advance/)
})

test("rejects non-advancing cursors, backward timestamps, and unsafe pagination IDs", async () => {
  const repeatedCursor = await fetchAccountTradeHistory({
    broker: {
      getFills: async ({ fromId }) => ({
        ok: true,
        data: [makeFill({ tradeId: fromId === undefined ? 2 : 1 })],
      }),
    },
    markets: [market],
    startTime: 50,
    limit: 1,
    requestDelayMs: 0,
  })
  assert.equal(repeatedCursor.ok, false)
  assert.match(repeatedCursor.errors[0].message, /cursor did not advance/)

  const backwards = await fetchAccountTradeHistory({
    broker: {
      getFills: async () => ({
        ok: true,
        data: [makeFill({ tradeId: 1,
executedAt: 200 }), makeFill({ tradeId: 2,
executedAt: 100 })],
      }),
    },
    markets: [market],
    startTime: 50,
    limit: 2,
    requestDelayMs: 0,
  })
  assert.equal(backwards.ok, false)
  assert.match(backwards.errors[0].message, /timestamps are missing, invalid, or moved backwards/)

  const unsafe = await fetchAccountTradeHistory({
    broker: {
      getFills: async () => ({
        ok: true,
        data: [makeFill({ tradeId: Number.MAX_SAFE_INTEGER })],
      }),
    },
    markets: [market],
    startTime: 50,
    limit: 1,
    requestDelayMs: 0,
  })
  assert.equal(unsafe.ok, false)
  assert.match(unsafe.errors[0].message, /cannot safely advance/)
})

test("rejects a baseline after an exchange execution timestamp", async () => {
  const result = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [makeFill({ tradeId: 1,
executedAt: 49 })] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /before the requested baseline/)
})


test("rejects account trade fills without an exchange execution timestamp", async () => {
  const result = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [makeFill({ tradeId: 1,
executedAt: undefined })] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /timestamps are missing/)
})


test("rejects an empty market catalog instead of treating an empty scan as complete history", async () => {
  const result = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [] }) },
    markets: [],
    startTime: 50,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /at least one canonical Market/)
})


test("rejects caller-supplied account-wide market-universe completeness", async () => {
  const result = await fetchAccountTradeHistory({
    broker: { getFills: async () => ({ ok: true,
data: [] }) },
    markets: [market],
    startTime: 50,
    requestDelayMs: 0,
    marketUniverseComplete: true,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /cannot certify the historical market universe/)
})


test("streams symbol-wide pages from the persisted trade cursor without retaining fill arrays", async () => {
  const fills = [
    makeFill({ tradeId: 11, executedAt: 101 }),
    makeFill({ tradeId: 12, executedAt: 102 }),
  ]
  const calls = []
  const pages = []
  const requests = []
  const result = await fetchAccountTradeHistory({
    broker: {
      async getFills(query) {
        calls.push(query)
        return {
          ok: true,
          data: query.fromId === 11 ? fills : [],
        }
      },
    },
    markets: [market],
    startTime: 0,
    fromIdBySymbol: { BTCUSDT: 11 },
    lastExecutedAtBySymbol: { BTCUSDT: 100 },
    limit: 2,
    requestDelayMs: 0,
    collectFills: false,
    onRequest: async (request) => requests.push(request),
    onPage: async (page) => pages.push(page),
  })

  assert.equal(result.ok, true)
  assert.deepEqual(calls, [
    { symbol: "BTCUSDT", limit: 2, fromId: 11 },
    { symbol: "BTCUSDT", limit: 2, fromId: 13 },
  ])
  assert.equal(result.data.fills.length, 0, "Streaming mode must not retain the account's fill history in memory.")
  assert.equal(result.data.fillsObserved, 2)
  assert.equal(result.data.lastTradeIdBySymbol.BTCUSDT, "12")
  assert.equal(result.data.lastExecutedAtBySymbol.BTCUSDT, 102)
  assert.equal(pages.length, 1)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].fromId, 11)
  assert.equal(requests[1].fromId, 13)
  assert.deepEqual(pages[0].fills, fills)
  assert.equal(pages[0].lastTradeId, "12")
})
