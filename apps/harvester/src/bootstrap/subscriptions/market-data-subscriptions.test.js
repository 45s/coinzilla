import assert from "node:assert/strict"
import test from "node:test"
import { subscribeToEnabledMarkets,
  assertAllMarketSubscriptions } from "./market-data-subscriptions.js"

function context(overrides = {}) {
  const broker = {
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
    subscribeForPrices: async () => ({ ok: true,
      data: { unsubscribe: async () => {},
      stream: "price" } }),
    subscribeForBookTicker: async () => ({ ok: true,
      data: { unsubscribe: async () => {},
      stream: "book" } }),
  }
  return {
    pairs: { BTCUSDT: { enabled: true } },
    broker,
    logger: { info() {},
      error() {} },
    eventPublisher: { publish: () => ({ ok: true }) },
    marketPriceIntake: new Map(),
    subscriptions: [],
    bookSubscriptions: [],
    tradingEnabled: false,
    settings: {},
    isStopped: () => false,
    isMarketPriceFresh: () => true,
    processMarketPrice: async () => ({ ok: true,
      data: {} }),
    processMarketBook: async () => ({ ok: true }),
    reportPriceError() {},
    executionRoutes: [],
    now: () => 100,
    allowPartialMarketData: true,
    ...overrides,
  }
}

test("skips disabled markets and reports missing routes when partial data is allowed", async () => {
  const disabled = context({ pairs: { BTCUSDT: { enabled: false } } })
  assert.deepEqual(await subscribeToEnabledMarkets({ context: disabled,
    reportPriceError() {} }), [])
  const missing = context({ broker: undefined })
  assert.deepEqual(await subscribeToEnabledMarkets({ context: missing,
    reportPriceError() {} }), ["BTCUSDT"])
})

test("fails closed when a required market route cannot be established", async () => {
  const input = context({ broker: undefined,
    allowPartialMarketData: false })
  await assert.rejects(subscribeToEnabledMarkets({ context: input,
    reportPriceError() {} }), /No market-data broker/)
})

test("tracks successful price subscriptions and exposes missing subscription summaries", async () => {
  const input = context()
  assert.deepEqual(await subscribeToEnabledMarkets({ context: input,
    reportPriceError() {} }), [])
  assert.equal(input.marketPriceIntake.get("BTCUSDT").marketPriceSubscriptionReady, true)
  assert.deepEqual(assertAllMarketSubscriptions({ enabledSymbols: ["BTCUSDT"],
    subscriptions: input.subscriptions,
    allowPartialMarketData: false }), { subscribedSymbols: ["BTCUSDT"],
    missingSubscriptions: [] })
  assert.throws(() => assertAllMarketSubscriptions({ enabledSymbols: ["BTCUSDT", "ETHUSDT"],
    subscriptions: input.subscriptions,
    allowPartialMarketData: false }), /did not establish market-price subscriptions/)
})

test("records a failed price subscription and retains the first book-stream failure", async () => {
  const events = []
  const failedPrice = context({ broker: { ...context().broker,
    subscribeForPrices: async () => ({ ok: false,
    errors: [new Error("price stream unavailable")] }) },
    eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } } })
  assert.deepEqual(await subscribeToEnabledMarkets({ context: failedPrice,
    reportPriceError() {} }), ["BTCUSDT"])
  assert.equal(events[0].data.stream, "market-price")
  const failedBook = context({ tradingEnabled: true,
    broker: { ...context().broker,
    subscribeForBookTicker: async () => ({ ok: false,
    errors: [new Error("book stream unavailable")] }) } })
  assert.deepEqual(await subscribeToEnabledMarkets({ context: failedBook,
    reportPriceError() {} }), ["BTCUSDT"])
  assert.equal(failedBook.marketPriceIntake.get("BTCUSDT").marketPriceSubscriptionReady, true)
})
