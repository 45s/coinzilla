import nodeTest from "node:test"
import assert from "node:assert/strict"
import { BrokerCapabilities, MarketStreamHealth } from "@coinzilla/entities"
import { subscribeToMarketData } from "./subscribe-to-market-data.js"

const test = (...args) => nodeTest(`[subscribe-to-market-data.test.js] ${args[0]}`, ...args.slice(1))

function createBrokerCapabilities({ status } = {}) {
  if (status === undefined) {
    return undefined
  }
  const capability = {
    type: "OBSERVE_MARKET_STREAM_HEALTH",
    status,
    ...(status === "SUPPORTED"
      ? {
        method: "subscribeForPrices",
        guarantee: "Publishes normalized market health.",
      }
      : {
        reason: "Health evidence is not available.",
      }),
  }
  return new BrokerCapabilities({
    provider: "binance",
    product: "spot",
    environment: {
      selector: "tradingMode",
      selectedMode: "testnet",
      supportedModes: ["testnet", "live"],
    },
    capabilities: [capability],
  })
}

function createBrokerFixture({
  calls,
  capabilities,
  subscribeForPrices,
  subscribeForBookTicker,
  getPrices,
  marketStreamHealthCapabilityStatus,
  publishInitialHealth = true,
}) {
  const brokerCapabilities = capabilities !== undefined
    ? capabilities
    : createBrokerCapabilities({ status: marketStreamHealthCapabilityStatus })
  return {
    capabilities: brokerCapabilities,
    subscribeForPrices: async (input) => {
      calls.push(`subscribe-price:${input.symbol}`)
      if (publishInitialHealth && marketStreamHealthCapabilityStatus === "SUPPORTED") {
        input.onHealth?.(new MarketStreamHealth({
          symbol: input.symbol,
          status: "OBSERVING",
          observedAt: 10_000,
          recoveryAttempts: 0,
        }))
      }
      return subscribeForPrices
        ? subscribeForPrices(input, calls)
        : { ok: true,
          data: { unsubscribe: async () => {},
            stream: "price" } }
    },
    subscribeForBookTicker: async (input) => {
      calls.push(`subscribe-book:${input.symbol}`)
      return subscribeForBookTicker
        ? subscribeForBookTicker(input, calls)
        : { ok: true,
          data: { unsubscribe: async () => {},
            stream: "book" } }
    },
    getPrices: async (input) => {
      calls.push(`ticker-price-request:${input.symbol}`)
      return getPrices
        ? getPrices(input, calls)
        : { ok: true,
          data: { symbol: input.symbol,
            price: "65000" } }
    },
  }
}

function createMarketProcessors({ calls,
  processMarketPrice,
  processMarketBook }) {
  return {
    processMarketPrice: processMarketPrice ?? (async (input) => {
      calls.push(`process-price:${input.symbol}`)
      return { ok: true,
        data: { decision: { action: "NO_ACTION" } } }
    }),
    processMarketBook: processMarketBook ?? (async ({ symbol }) => {
      calls.push(`process-book:${symbol}`)
      return { ok: true }
    }),
  }
}

const createFixture = ({
  tradingEnabled = false,
  pairs = { BTCUSDT: { enabled: true,
      orderQuantity: 0.01 } },
  subscribeForPrices,
  subscribeForBookTicker,
  getPrices,
  marketStreamHealthCapabilityStatus = "SUPPORTED",
  publishInitialHealth = true,
  capabilities,
  marketDataProviderIdentities,
  marketDataEnvironment,
  logger = {},
  onMarketPriceError = () => {},
  processMarketPrice,
  processMarketBook,
  isStopped = () => false,
} = {}) => {
  const calls = []
  const events = []
  const subscriptions = []
  const bookSubscriptions = []
  const marketPriceIntake = new Map()
  const broker = createBrokerFixture({ calls,
    subscribeForPrices,
    subscribeForBookTicker,
    getPrices,
    marketStreamHealthCapabilityStatus,
    publishInitialHealth,
    capabilities })
  const processors = createMarketProcessors({ calls,
    processMarketPrice,
    processMarketBook })
  const result = subscribeToMarketData({
    broker,
    brokerName: "binance",
    eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } },
    logger,
    tradingEnabled,
    pairs,
    settings: {},
    ...processors,
    isMarketPriceFresh: (marketPrice) => marketPrice.timestamp === 10_000,
    now: () => 10_000,
    isStopped,
    onMarketPriceError,
    subscriptions,
    bookSubscriptions,
    marketPriceIntake,
    marketDataProviderIdentities,
    marketDataEnvironment,
  })
  return { result,
    calls,
    events,
    subscriptions,
    bookSubscriptions,
    marketPriceIntake }
}

test("preserves configured market-data source identity on live price events", async () => {
  const sourceIdentity = {
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "account-primary",
    environment: "testnet",
  }
  const processed = []
  const fixture = createFixture({
    marketDataProviderIdentities: { BTCUSDT: sourceIdentity },
    subscribeForPrices: async ({ symbol,
  onPrice }) => {
      await onPrice({ symbol,
  price: "65000",
  timestamp: 10_000 })
      return { ok: true,
  data: { unsubscribe: async () => {},
    stream: "price" } }
    },
    processMarketPrice: async ({ priceEvent }) => {
      processed.push(priceEvent)
      return { ok: true,
  data: { decision: { action: "NO_ACTION" } } }
    },
  })
  await fixture.result
  assert.deepEqual(processed[0], {
    symbol: "BTCUSDT",
    price: "65000",
    timestamp: 10_000,
    ...sourceIdentity,
  })
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").hasFreshWebSocketPrice, true)
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").initialPriceSeeded, false)
})

test("preserves configured market-data source identity on initial price snapshots", async () => {
  const sourceIdentity = {
    providerInstanceId: "binance-testnet-secondary",
    providerType: "binance",
    accountId: "account-secondary",
    environment: "testnet",
  }
  const processed = []
  const fixture = createFixture({
    tradingEnabled: true,
    marketDataProviderIdentities: { BTCUSDT: sourceIdentity },
    processMarketPrice: async ({ priceEvent }) => {
      processed.push(priceEvent)
      return { ok: true,
  data: { decision: { action: "NO_ACTION" } } }
    },
  })
  await fixture.result
  assert.deepEqual(processed[0], {
    symbol: "BTCUSDT",
    price: "65000",
    timestamp: 10_000,
    ...sourceIdentity,
  })
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").initialPriceSeeded, true)
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").hasFreshWebSocketPrice, false)
})

test("establishes all enabled book/price streams before WebSocket API ticker.price seeding", async () => {
  const fixture = createFixture({ tradingEnabled: true })
  const result = await fixture.result

  assert.deepEqual(
    fixture.calls,
    ["subscribe-book:BTCUSDT", "subscribe-price:BTCUSDT", "ticker-price-request:BTCUSDT", "process-price:BTCUSDT"],
    "Every enabled stream must be active before the initial WebSocket API ticker.price response is processed.",
  )
  assert.equal(result.subscriptions.length, 1, "The market-price subscription must be returned for shutdown ownership.")
  assert.equal(result.bookSubscriptions.length, 1, "The book subscription must be returned for shutdown ownership.")
  assert.equal(result.marketPriceIntake.has("BTCUSDT"), true, "Per-market WebSocket intake state must be retained.")
})


test("tracks accepted book-ticker work in the per-market shutdown intake state", async () => {
  let releaseBookTask
  const bookTask = new Promise((resolve) => {
    releaseBookTask = resolve
  })
  const fixture = createFixture({
    tradingEnabled: true,
    processMarketBook: async () => {
      await bookTask
      return { ok: true }
    },
    subscribeForBookTicker: async ({ symbol,
  onBookTicker }) => {
      onBookTicker({
        symbol,
        bidPrice: "64999",
        bidQuantity: "1",
        askPrice: "65001",
        askQuantity: "1",
      })
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "book",
        },
      }
    },
  })

  await fixture.result
  const intakeState = fixture.marketPriceIntake.get("BTCUSDT")
  assert.equal(
    typeof intakeState.latestWebSocketBookTask?.then,
    "function",
    "The accepted book-ticker task must be retained beside the market-price task for shutdown draining.",
  )
  assert.equal(
    intakeState.latestWebSocketPriceTask,
    null,
    "Tracking a book task must not fabricate a market-price task.",
  )

  releaseBookTask()
  const result = await intakeState.latestWebSocketBookTask
  assert.equal(result.ok, true, "The tracked book task must preserve the original processing result.")
})

test("does not mark a skipped stale book ticker as fresh", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    processMarketBook: async () => ({
      ok: true,
      data: {
        skipped: true,
        reason: "STALE_MARKET_BOOK",
      },
    }),
    subscribeForBookTicker: async ({ symbol, onBookTicker }) => {
      await onBookTicker({
        symbol,
        bidPrice: "64999",
        bidQuantity: "1",
        askPrice: "65001",
        askQuantity: "1",
        timestamp: 10_000,
      })
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "book",
        },
      }
    },
  })

  await fixture.result
  const intake = fixture.marketPriceIntake.get("BTCUSDT")
  const processed = await intake.latestWebSocketBookTask

  assert.equal(processed.data.reason, "STALE_MARKET_BOOK")
  assert.equal(
    intake.hasFreshWebSocketBook,
    false,
    "A skipped book must not satisfy the first-fresh-book readiness gate.",
  )
})

test("skips WebSocket API ticker.price seeding when a fresh stream price arrives during subscription setup", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    subscribeForPrices: async ({ symbol,
  onPrice }) => {
      await onPrice({ symbol,
price: "65000",
timestamp: 10_000 })
      return { ok: true,
data: { unsubscribe: async () => {},
stream: "price" } }
    },
  })
  await fixture.result

  assert.equal(fixture.calls.includes("ticker-price-request:BTCUSDT"), false, "A fresh first WebSocket Streams price must avoid a redundant ticker.price request.")
  assert.equal(fixture.calls.includes("process-price:BTCUSDT"), true, "The fresh WebSocket price must be processed.")
})


test("distinguishes subscription acknowledgements from accepted first price and book events", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    subscribeForPrices: async ({ symbol, onPrice }) => {
      await onPrice({ symbol,
price: "65000",
timestamp: 10_000 })
      return { ok: true,
data: { unsubscribe: async () => {},
stream: "price" } }
    },
    subscribeForBookTicker: async ({ symbol, onBookTicker }) => {
      await onBookTicker({
        symbol,
        bidPrice: "64999",
        bidQuantity: "1",
        askPrice: "65001",
        askQuantity: "1",
        timestamp: 10_000,
      })
      return { ok: true,
data: { unsubscribe: async () => {},
stream: "book" } }
    },
  })
  await fixture.result
  const intake = fixture.marketPriceIntake.get("BTCUSDT")

  assert.equal(intake.marketPriceSubscriptionReady, true, "The price subscription acknowledgement must be tracked.")
  assert.equal(intake.hasFreshWebSocketPrice, true, "Only an accepted valid price event may satisfy first-price evidence.")
  assert.equal(intake.bookSubscriptionReady, true, "The book subscription acknowledgement must be tracked.")
  assert.equal(intake.hasFreshWebSocketBook, true, "Only an accepted book event may satisfy first-book evidence.")
  assert.equal(intake.initialPriceSeeded, false, "A live first price must not be mislabeled as an initial REST/WebSocket API seed.")
})


test("rejects new price and book callbacks after the market intake fence", async () => {
  let intakeStopped = false
  let onPrice
  let onBookTicker
  const fixture = createFixture({
    tradingEnabled: true,
    isStopped: () => intakeStopped,
    subscribeForPrices: async ({ onPrice: handler }) => {
      onPrice = handler
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "price",
        },
      }
    },
    subscribeForBookTicker: async ({ onBookTicker: handler }) => {
      onBookTicker = handler
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "book",
        },
      }
    },
  })

  await fixture.result
  const intakeState = fixture.marketPriceIntake.get("BTCUSDT")
  assert.equal(intakeState.latestWebSocketPriceTask, null, "Startup ticker seeding must not fabricate a WebSocket callback task.")
  assert.equal(intakeState.latestWebSocketBookTask, undefined, "No book callback task should exist before the stream delivers one.")

  intakeStopped = true
  const skippedPrice = onPrice({
    symbol: "BTCUSDT",
    price: "65001",
    timestamp: 10_000,
  })
  const skippedBook = onBookTicker({
    symbol: "BTCUSDT",
    bidPrice: "65000",
    bidQuantity: "1",
    askPrice: "65002",
    askQuantity: "1",
  })

  assert.equal(skippedPrice.data.reason, "STOPPING", "The price callback must reject new work after the market intake fence.")
  assert.equal(skippedBook.data.reason, "STOPPING", "The book callback must reject new work after the market intake fence.")
  assert.equal(intakeState.latestWebSocketPriceTask, null, "A fenced price callback must not replace the drained task reference.")
  assert.equal(intakeState.latestWebSocketBookTask, undefined, "A fenced book callback must not register new work after the drain.")
})

test("read-only mode subscribes to prices without book streams or WebSocket API ticker.price seeding", async () => {
  const fixture = createFixture({ tradingEnabled: false })
  await fixture.result

  assert.deepEqual(fixture.calls, ["subscribe-price:BTCUSDT"], "Read-only mode must not establish trading book streams or request ticker-price snapshots.")
  assert.equal(fixture.bookSubscriptions.length, 0, "Read-only mode must not retain book subscriptions.")
})

test("publishes subscription failure evidence and rejects incomplete market intake", async () => {
  const fixture = createFixture({
    subscribeForPrices: async () => ({ ok: false,
errors: [new Error("stream unavailable")] }),
  })

  await assert.rejects(
    fixture.result,
    /Unable to subscribe to market prices for BTCUSDT: stream unavailable/,
    "A market-price subscription without an unsubscribe handle must fail startup.",
  )
  assert.equal(fixture.events.length, 1, "A failed market subscription must publish one lifecycle failure event.")
  assert.equal(fixture.events[0].data.stream, "market-price", "The failure event must identify the market-price stream.")
})

test("logs an exact post-only rejection as WARN without reporting a generic market-price error", async () => {
  const warnings = []
  const errors = []
  const rejection = Object.assign(
    new Error("Order would immediately match and take."),
    { code: "POST_ONLY_WOULD_TAKE" },
  )
  const fixture = createFixture({
    logger: {
      warn: (entry) => warnings.push(entry),
      error: (entry) => errors.push(entry),
    },
    onMarketPriceError: (details) => errors.push(details),
    processMarketPrice: async () => ({ ok: false,
errors: [rejection] }),
    subscribeForPrices: async ({ onPrice }) => {
      await onPrice({ symbol: "BTCUSDT",
price: "65000",
timestamp: 10_000 })
      return { ok: true,
data: { unsubscribe: async () => {},
stream: "price" } }
    },
  })

  await fixture.result

  assert.deepEqual(warnings, [{
    message: "Binance rejected a post-only LIMIT_MAKER order",
    symbol: "BTCUSDT",
    orderType: "LIMIT_MAKER",
    reason: "WOULD_IMMEDIATELY_MATCH",
    brokerMessage: "Order would immediately match and take.",
  }])
  assert.equal(errors.length, 0, "Expected post-only rejection must not reach the generic ERROR handler.")
})

test("keeps unrelated broker failures on the generic ERROR path", async () => {
  const warnings = []
  const errors = []
  const failure = Object.assign(new Error("insufficient balance"), { code: -2010 })
  const fixture = createFixture({
    logger: {
      warn: (entry) => warnings.push(entry),
      error: (entry) => errors.push(entry),
    },
    onMarketPriceError: (details) => errors.push(details),
    processMarketPrice: async () => ({ ok: false,
errors: [failure] }),
    subscribeForPrices: async ({ onPrice }) => {
      await onPrice({ symbol: "BTCUSDT",
price: "65000",
timestamp: 10_000 })
      return { ok: true,
data: { unsubscribe: async () => {},
stream: "price" } }
    },
  })

  await fixture.result

  assert.equal(warnings.length, 0, "An unrelated broker failure must not be downgraded to a warning.")
  assert.equal(errors.length, 1, "An unrelated broker failure must continue through the generic error handler.")
  assert.equal(errors[0].errors[0], failure)
})


test("fails closed when a production capability declaration omits stream health", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    capabilities: Object.freeze({
      capabilities: Object.freeze([]),
    }),
  })
  await fixture.result
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").marketStreamHealthCapabilityStatus, "UNKNOWN")
  assert.equal(fixture.calls.includes("process-price:BTCUSDT"), false)
})

test("rejects provider-specific or malformed health snapshots at the BrokerPort boundary", async () => {
  let resultFromPriceCallback
  const fixture = createFixture({
    tradingEnabled: true,
    publishInitialHealth: false,
    subscribeForPrices: async ({ symbol, onHealth, onPrice }) => {
      onHealth({
        symbol,
        status: "BINANCE_AGGTRADE_GAP",
        observedAt: 10_000,
        lastAggTradeId: 100,
      })
      resultFromPriceCallback = await onPrice({
        symbol,
        price: "65000",
        timestamp: 10_000,
      })
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "price",
        },
      }
    },
  })
  await fixture.result
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").marketStreamHealthSnapshot, null)
  assert.equal(resultFromPriceCallback.data.reason, "MARKET_PRICE_STREAM_UNHEALTHY")
})

test("preserves observation-only price ingestion without a health capability", async () => {
  const fixture = createFixture({
    tradingEnabled: false,
    marketStreamHealthCapabilityStatus: "UNKNOWN",
    publishInitialHealth: false,
  })

  const result = await fixture.emitPrice("BTCUSDT")

  assert.equal(result.processed, true)
  assert.ok(fixture.calls.includes("process-price:BTCUSDT"))
})

test("seeds observation-only market prices without a health capability", async () => {
  const fixture = createFixture({
    tradingEnabled: false,
    marketStreamHealthCapabilityStatus: "UNKNOWN",
    publishInitialHealth: false,
  })

  await fixture.result

  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").initialPriceSeeded, true)
  assert.ok(fixture.calls.includes("process-price:BTCUSDT"))
})

test("does not evaluate an initial price seed for a provider without stream-health support", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    marketStreamHealthCapabilityStatus: "UNSUPPORTED",
  })
  await fixture.result
  assert.equal(fixture.calls.includes("process-price:BTCUSDT"), false)
  assert.equal(fixture.marketPriceIntake.get("BTCUSDT").initialPriceSeeded, false)
})

test("fails closed for a provider whose shared health capability is unsupported", async () => {
  let resultFromPriceCallback
  const fixture = createFixture({
    tradingEnabled: true,
    marketStreamHealthCapabilityStatus: "UNSUPPORTED",
    subscribeForPrices: async ({ symbol, onPrice }) => {
      resultFromPriceCallback = await onPrice({
        symbol,
        price: "65000",
        timestamp: 10_000,
      })
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "price",
        },
      }
    },
  })
  await fixture.result
  assert.equal(resultFromPriceCallback.data.reason, "MARKET_PRICE_STREAM_UNHEALTHY")
  assert.equal(fixture.calls.includes("process-price:BTCUSDT"), false)
})

function createMarketHealthFixture() {
  let onPrice
  let onHealth
  const processed = []
  const fixture = createFixture({
    tradingEnabled: true,
    marketStreamHealthCapabilityStatus: "SUPPORTED",
    marketDataProviderIdentities: {
      BTCUSDT: {
        providerInstanceId: "binance-testnet-primary",
        providerType: "binance",
        accountId: "account-primary",
        environment: "testnet",
      },
    },
    subscribeForPrices: async (input) => {
      ({ onPrice, onHealth } = input)
      onHealth(new MarketStreamHealth({
        symbol: "BTCUSDT",
        status: "RECOVERING",
        recoveryAttempts: 0,
        observedAt: 10_000,
      }))
      return {
        ok: true,
        data: {
          unsubscribe: async () => {},
          stream: "price",
        },
      }
    },
    processMarketPrice: async (input) => {
      processed.push(input)
      return {
        ok: true,
        data: {
          decision: {
            action: "NO_ACTION",
          },
        },
      }
    },
  })
  return {
    fixture,
    processed,
    get onPrice() {
      return onPrice
    },
    publishHealth(snapshot) {
      onHealth(new MarketStreamHealth(snapshot))
    },
  }
}

test("projects normalized broker health and gates price evaluation until recovery", async () => {
  const setup = createMarketHealthFixture()
  await setup.fixture.result
  const intake = setup.fixture.marketPriceIntake.get("BTCUSDT")
  assert.equal(intake.marketStreamHealthSnapshot.status, "RECOVERING")

  const blocked = await setup.onPrice({
    symbol: "BTCUSDT",
    price: "65001",
    timestamp: 10_000,
  })
  assert.equal(blocked.data.reason, "MARKET_PRICE_STREAM_UNHEALTHY")
  assert.equal(setup.processed.length, 0)

  setup.publishHealth({
    symbol: "BTCUSDT",
    status: "RECOVERED",
    observedAt: 10_100,
  })
  const recovered = await setup.onPrice({
    symbol: "BTCUSDT",
    price: "65002",
    timestamp: 10_000,
  })
  assert.equal(recovered.ok, true)
  assert.equal(setup.processed.length, 1)
})
