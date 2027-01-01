import assert from "node:assert/strict"
import test from "node:test"
import { seedMissingInitialPrices } from "./market-price-initial-seeding.js"

function fixture(overrides = {}) {
  const intake = { marketPriceSubscriptionReady: true,
    hasFreshWebSocketPrice: false }
  const broker = { providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
    getPrices: async () => ({ ok: true,
    data: { symbol: "BTCUSDT",
    price: "10" } }) }
  return {
    context: { pairs: { BTCUSDT: { enabled: true } },
      marketPriceIntake: new Map([["BTCUSDT", intake]]),
      broker,
      now: () => 100,
      processMarketPrice: async () => ({ ok: true,
      data: { decision: { action: "NO_ACTION" } } }),
      executionRoutes: [],
      settings: {},
      logger: { error() {},
      debug() {},
      info() {} },
      allowPartialMarketData: true,
      ...overrides },
    intake,
  }
}

test("seeds an enabled subscribed market and marks its initial price", async () => {
  const { context,
    intake } = fixture()
  assert.deepEqual(await seedMissingInitialPrices({ context,
    reportPriceError() {} }), [])
  assert.equal(intake.initialPriceSeeded, true)
  assert.equal(intake.lastPriceTimestamp, 100)
  assert.equal(intake.lastPriceSource, "INITIAL_SEED")
})

test("keeps an explicitly skipped initial price seed blocked and reports the reason", async () => {
  const reports = []
  const skipped = fixture({
    processMarketPrice: async () => ({
      ok: true,
      data: {
        skipped: true,
        reason: "USER_DATA_NOT_READY",
      },
    }),
  })

  assert.deepEqual(await seedMissingInitialPrices({
    context: skipped.context,
    reportPriceError: (details) => reports.push(details),
  }), ["BTCUSDT"])
  assert.equal(skipped.intake.initialPriceSeeded, undefined)
  assert.equal(skipped.intake.lastPriceTimestamp, undefined)
  assert.equal(skipped.intake.lastPriceSource, undefined)
  assert.equal(reports.length, 1)
  assert.equal(reports[0].errors[0].code, "HARVESTER_INITIAL_MARKET_PRICE_PROCESSING_NOT_ACCEPTED")
})

test("skips disabled, unsubscribed and already-fresh websocket markets", async () => {
  const disabled = fixture({ pairs: { BTCUSDT: { enabled: false } } })
  assert.deepEqual(await seedMissingInitialPrices({ context: disabled.context,
    reportPriceError() {} }), [])
  const unsubscribed = fixture()
  unsubscribed.intake.marketPriceSubscriptionReady = false
  assert.deepEqual(await seedMissingInitialPrices({ context: unsubscribed.context,
    reportPriceError() {} }), ["BTCUSDT"])
  const fresh = fixture()
  fresh.intake.hasFreshWebSocketPrice = true
  assert.deepEqual(await seedMissingInitialPrices({ context: fresh.context,
    reportPriceError() {} }), [])
})

test("reports missing intake state and broker lookup failures when partial data is allowed", async () => {
  const missing = fixture({ marketPriceIntake: new Map() })
  assert.deepEqual(await seedMissingInitialPrices({ context: missing.context,
    reportPriceError() {} }), ["BTCUSDT"])
  const failed = fixture({ broker: { ...fixture().context.broker,
    getPrices: async () => ({ ok: false,
    errors: [new Error("ticker unavailable")] }) } })
  assert.deepEqual(await seedMissingInitialPrices({ context: failed.context,
    reportPriceError() {} }), ["BTCUSDT"])
})

test("rejects mismatched ticker symbols and preserves process-market failures", async () => {
  const mismatch = fixture({ broker: { ...fixture().context.broker,
    getPrices: async () => ({ ok: true,
    data: { symbol: "ETHUSDT",
    price: "10" } }) } })
  assert.deepEqual(await seedMissingInitialPrices({ context: mismatch.context,
    reportPriceError() {} }), ["BTCUSDT"])
  const reports = []
  const rejected = fixture({ processMarketPrice: async () => ({ ok: false,
    errors: [new Error("not accepted")] }) })
  assert.deepEqual(await seedMissingInitialPrices({ context: rejected.context,
    reportPriceError: (x) => reports.push(x) }), ["BTCUSDT"])
  assert.equal(rejected.intake.initialPriceSeeded, undefined)
  assert.equal(rejected.intake.lastPriceTimestamp, undefined)
  assert.equal(reports.length, 1)
})


test("uses a typed error when strict startup cannot find enabled-market intake state", async () => {
  const { context } = fixture({ marketPriceIntake: new Map(),
    allowPartialMarketData: false })
  await assert.rejects(
    seedMissingInitialPrices({ context,
      reportPriceError() {} }),
    (error) => error.name === "MarketPriceSeedError" &&
      error.code === "HARVESTER_MARKET_PRICE_INTAKE_STATE_MISSING",
  )
})
