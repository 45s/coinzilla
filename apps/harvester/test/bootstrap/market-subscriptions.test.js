import nodeTest from "node:test"
import assert from "node:assert/strict"
import * as shared from "./start-harvester-test-support.js"

const { mkdtemp, rm, os, path, Asset, Balance, CanonicalOrder, Money, Quantity, createFileOperationalStateStore, recordConfigurationBaseline, waitForTestSignal, appConfig, withExternalOrdersPolicy, createMarketMetadata, createOpenOrderSnapshot, createBroker, binanceEnv, startHarvesterForTest, createTwoMarketStartupConfig } = shared
const test = (...args) => nodeTest(`[market-subscriptions.test.js] ${args[0]}`, ...args.slice(1))

function configureDelayedTickerPricePort({ broker, calls, firstTicker, resolveFirstTickerRequested }) {
  broker.getPrices = async ({ symbol }) => {
    calls.push(`prices:${symbol}`)
    if (symbol === "BTCUSDT") {
      resolveFirstTickerRequested()
      return firstTicker
    }
    return { ok: true,
      data: { symbol,
        price: "65000" } }
  }
}

function configureDelayedTickerAccountSnapshot(broker) {
  let accountSnapshotTime = 0
  broker.getAccountSnapshot = async () => {
    accountSnapshotTime += 1
    const balances = ["BTC", "ETH", "USDT"].map((code) => {
      const asset = new Asset({ id: `asset:${code}`,
        code })
      return new Balance({
        free: new Quantity({ amount: "0",
          asset }),
        locked: new Quantity({ amount: "0",
          asset }),
      })
    })
    return { ok: true,
      data: { balances,
        sourceTime: accountSnapshotTime } }
  }
}

function configureDelayedTickerOrderPort(broker) {
  let placeOrderCalls = 0
  broker.placeOrder = async () => {
    placeOrderCalls += 1
    return { ok: true }
  }
  return () => placeOrderCalls
}

function configureDelayedTickerSubscriptionPort(broker) {
  let resolveSecondSubscription
  const secondSubscription = new Promise((resolve) => {
    resolveSecondSubscription = resolve
  })
  const { subscribeForPrices } = broker
  broker.subscribeForPrices = async (input) => {
    const result = await subscribeForPrices(input)
    if (input.symbol === "ETHUSDT") {
      resolveSecondSubscription()
    }
    return result
  }
  return secondSubscription
}

function createDelayedFirstTickerBroker({ broker, calls }) {
  let resolveFirstTicker
  let resolveFirstTickerRequested
  const firstTicker = new Promise((resolve) => {
    resolveFirstTicker = resolve
  })
  const firstTickerRequested = new Promise((resolve) => {
    resolveFirstTickerRequested = resolve
  })
  configureDelayedTickerPricePort({ broker,
    calls,
    firstTicker,
    resolveFirstTickerRequested })
  configureDelayedTickerAccountSnapshot(broker)
  const getPlaceOrderCalls = configureDelayedTickerOrderPort(broker)
  const secondSubscription = configureDelayedTickerSubscriptionPort(broker)
  return { secondSubscription,
    firstTickerRequested,
    resolveFirstTicker,
    getPlaceOrderCalls }
}

async function assertSecondMarketSubscribedBeforeTicker({
  calls,
  secondSubscription,
  firstTickerRequested,
}) {
  await waitForTestSignal(
    secondSubscription,
    "second enabled market subscription",
    () => ({ calls }),
    2000,
  )
  await waitForTestSignal(
    firstTickerRequested,
    "first market REST ticker request",
    () => ({ calls }),
    2000,
  )
  assert.ok(
    calls.indexOf("subscribe:ETHUSDT") < calls.indexOf("prices:BTCUSDT"),
    `Expected ETH subscription before BTC ticker seed; calls: ${calls.join(", ")}`,
  )
  assert.ok(calls.includes("subscribe:book:BTCUSDT"), "The first enabled market must have its book-ticker subscription before the initial ticker wait.")
  assert.ok(calls.includes("subscribe:book:ETHUSDT"), "The second enabled market must also be subscribed before the first market ticker wait.")
}

function createExternalBuyOrder({ market, clientOrderId, brokerOrderId, price, quantity }) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: price,
      asset: market.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: market.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
  })
}

function assertStrategyScopedMarketSubscriptions({ runtime, calls, candleSubscriptions, logs }) {
  assert.equal(runtime.userDataReady, true, "An external order must not block account/user-data readiness globally.")
  assert.deepEqual(runtime.subscriptions, ["ETHUSDT", "BTCUSDT"], "The runtime reports strategy price subscriptions plus independently configured volatility candle subscriptions.")
  assert.ok(calls.includes("subscribe:ETHUSDT"), "The unblocked ETHUSDT market must retain its own price subscription.")
  assert.equal(calls.includes("subscribe:BTCUSDT"), false, "The strategy-blocked BTCUSDT market must not receive a price subscription.")
  assert.ok(calls.includes("subscribe:book:ETHUSDT"), "The unblocked ETHUSDT market must retain its book-ticker subscription.")
  assert.equal(calls.includes("subscribe:book:BTCUSDT"), false, "The strategy-blocked BTCUSDT market must not receive a book-ticker subscription.")
  assert.deepEqual(candleSubscriptions, ["BTCUSDT", "ETHUSDT"], "Volatility candle subscriptions follow market configuration, independently of strategy external-order policy.")
  const audit = logs.find((entry) =>
    entry.message === "Account-wide open-orders snapshot recorded; unowned orders remain external and untouched")
  assert.equal(audit?.readiness, "BLOCKED", "The account-wide external-order audit must remain blocked even though ETHUSDT is independently eligible.")
}

async function createStrategyScopedMarketRuntimeFixture() {
  const { market } = createMarketMetadata("BTCUSDT")
  const externalCanonicalOrder = createExternalBuyOrder({
    market,
    clientOrderId: "manual-client-order",
    brokerOrderId: "manual-broker-order",
    price: "64000",
    quantity: "0.01",
  })
  const { market: ignoredMarket } = createMarketMetadata("ETHUSDT")
  const ignoredExternalOrder = createExternalBuyOrder({
    market: ignoredMarket,
    clientOrderId: "manual-eth-client-order",
    brokerOrderId: "manual-eth-broker-order",
    price: "2400",
    quantity: "0.1",
  })
  const config = withExternalOrdersPolicy("BTCUSDT", "block")
  config.strategies.CG_coinGrabber.pairs.ETHUSDT = {
    ...appConfig.strategies.CG_coinGrabber.pairs.ETHUSDT,
    enabled: true,
    externalOrdersPolicy: "ignore",
  }
  const calls = []
  const broker = createBroker(calls, {
    externalOpenOrders: [
      createOpenOrderSnapshot({ order: externalCanonicalOrder }),
      createOpenOrderSnapshot({ order: ignoredExternalOrder }),
    ],
  })
  const candleSubscriptions = []
  const { subscribeForCandles } = broker
  broker.subscribeForCandles = async (input) => {
    candleSubscriptions.push(input.symbol)
    return subscribeForCandles(input)
  }
  const logs = []
  const runtime = await startHarvesterForTest({
    loadConfig: async () => config,
    env: binanceEnv,
    brokerAdapterFactory: () => broker,
    evaluateStrategy: () => ({ action: "NO_ACTION" }),
    logger: {
      info: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  })
  return { runtime,
    calls,
    candleSubscriptions,
    logs }
}

test("fails closed when the effective configuration has no enabled markets", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-empty-effective-markets-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const operationalStateStore = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "empty-effective-markets-test",
  })
  await operationalStateStore.initialize()
  const disabledConfig = {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        pairs: Object.fromEntries(Object.entries(appConfig.strategies.CG_coinGrabber.pairs).map(([symbol, pair]) => [
          symbol,
          {
            ...pair,
            enabled: false,
          },
        ])),
      },
    },
  }
  const baseline = await recordConfigurationBaseline({
    operationalStateStore,
    appConfig: disabledConfig,
  })
  assert.equal(baseline.ok, false, "A runtime baseline must not accept a configuration with no enabled markets.")
  assert.match(baseline.errors[0].message, /at least one enabled market/, "The baseline must explain why a configuration without enabled markets is rejected.")
  const records = await operationalStateStore.readAll()
  assert.equal(records.ok, true, records.errors?.[0]?.message)
  assert.equal(records.data.records.some(({ factType }) => factType === "CONFIGURATION_BASELINE"), false,
    "A failed effective-market check must not persist a misleading configuration baseline.")
})

test("does not subscribe to a market blocked by this strategy's external-order policy", async () => {
  const fixture = await createStrategyScopedMarketRuntimeFixture()
  try {
    assertStrategyScopedMarketSubscriptions(fixture)
  } finally {
    await fixture.runtime.stop()
  }
})

test("subscribes only enabled pairs for Binance trading", async () => {
  const calls = []
  const broker = createBroker(calls)
  const result = await startHarvesterForTest({
    loadConfig: async () => appConfig,
    env: binanceEnv,
    brokerAdapterFactory: () => broker,
    logger: {
      info() {},
      error() {}
    },
  })
  assert.equal(result.connected, true, "Expected result.connected to equal true in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.tradingEnabled, true, "Expected result.tradingEnabled to equal true in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.strategyMode, "conservative", "Expected result.strategyMode to equal \"conservative\" in \"subscribes only enabled pairs for Binance trading\".")
  assert.deepEqual(result.subscriptions, ["BTCUSDT"], "Expected result.subscriptions to match the expected structure in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.getMarketMetadata({ symbol: "BTCUSDT" }).market.symbol, "BTCUSDT", "Expected result.getMarketMetadata({ symbol: \"BTCUSDT\" }).market.symbol to equal \"BTCUSDT\" in \"subscribes only enabled pairs for Binance trading\".")
  assert.ok(result.recoveredState, "Expected condition (result.recoveredState) to be true in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.recoveredState.requiresExchangeReconciliation, false, "Expected result.recoveredState.requiresExchangeReconciliation to equal false in \"subscribes only enabled pairs for Binance trading\".")
  assert.deepEqual(result.recoveredState.pausedMarkets, new Set(), "Expected result.recoveredState.pausedMarkets to match the expected structure in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.recoveredState.orderRegistry.orders.length, 0, "Expected result.recoveredState.orderRegistry.orders.length to equal 0 in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.userDataReady, true, "Expected result.userDataReady to equal true in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.placeOrder, undefined, "Expected result.placeOrder to equal undefined in \"subscribes only enabled pairs for Binance trading\".")
  assert.equal(result.broker, undefined, "Expected result.broker to equal undefined in \"subscribes only enabled pairs for Binance trading\".")
  await result.stop()
  await result.stop()
  assert.deepEqual(calls, [
    "connect", "filters:BTCUSDT", "filters:ETHUSDT", "subscribe:user-data", "account:snapshot",
    "subscribe:book:BTCUSDT", "subscribe:BTCUSDT", "account:snapshot",
    "unsubscribe:book:BTCUSDT", "unsubscribe:BTCUSDT", "unsubscribe:user-data", "disconnect",
  ], "Expected calls to match the expected structure in \"subscribes only enabled pairs for Binance trading\".")
})

test("subscribes every enabled market before waiting for the first market's REST ticker seed", async () => {
  const calls = []
  const broker = createBroker(calls)
  const race = createDelayedFirstTickerBroker({
    broker,
    calls,
  })
  const startup = startHarvesterForTest({
    loadConfig: async () => createTwoMarketStartupConfig(),
    env: {
      ...binanceEnv,
      NODE_ENV: "development",
    },
    brokerAdapterFactory: () => broker,
    logger: {
      info() {},
      error() {},
      debug() {},
    },
  })

  await assertSecondMarketSubscribedBeforeTicker({
    calls,
    secondSubscription: race.secondSubscription,
    firstTickerRequested: race.firstTickerRequested,
  })
  race.resolveFirstTicker({
    ok: true,
    data: {
      symbol: "BTCUSDT",
      price: "65000",
    },
  })
  const runtime = await startup
  assert.deepEqual(runtime.subscriptions, ["BTCUSDT", "ETHUSDT"], "The runtime must subscribe to every enabled market exactly once.")
  assert.equal(race.getPlaceOrderCalls(), 0, "The Trading Engine must not submit an order before all enabled market subscriptions and ticker seeding complete.")
  await runtime.stop()
})

test("disconnects when a market price subscription fails", async () => {
  const calls = []
  const broker = createBroker(calls, {
    subscribeResult: {
      ok: false,
      errors: [new Error("stream unavailable")]
    },
  })
  await assert.rejects(
    startHarvesterForTest({
      loadConfig: async () => appConfig,
      env: binanceEnv,
      brokerAdapterFactory: () => broker,
      logger: {
        info() {},
        error() {}
      },
    }),
    /Unable to subscribe to market prices for BTCUSDT: stream unavailable/,
    "A failed BTCUSDT price subscription must abort startup and enter rollback.",
  )
  assert.deepEqual(calls, [
    "connect",
    "filters:BTCUSDT",
    "filters:ETHUSDT",
    "subscribe:user-data",
    "account:snapshot",
    "subscribe:book:BTCUSDT",
    "subscribe:BTCUSDT",
    "unsubscribe:book:BTCUSDT",
    "unsubscribe:user-data",
    "disconnect",
  ], "A failed BTCUSDT subscription must clean up the attempted market stream and user-data stream before disconnecting.")
})

function createLaterMarketSubscriptionFailureConfig() {
  return {
    ...appConfig,
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        pairs: {
          ...appConfig.strategies.CG_coinGrabber.pairs,
          ETHUSDT: {
            enabled: true,
            tradingEnvironment: "both",
            investmentLimit: "100",
            orderQuantity: "0.1",
            fees: {
              makerRate: "0",
              takerRate: "0",
            }
          },
        },
      },
    },
  }

}

test("unsubscribes earlier markets when a later market subscription fails", async () => {
  const calls = []
  const broker = createBroker(calls, {
    subscribeResultBySymbol: {
      ETHUSDT: {
        ok: false,
        errors: [new Error("stream unavailable")]
      },
    },
  })
  const config = createLaterMarketSubscriptionFailureConfig()
  await assert.rejects(
    startHarvesterForTest({
      loadConfig: async () => config,
      env: binanceEnv,
      brokerAdapterFactory: () => broker,
      logger: {
        info() {},
        error() {}
      },
    }),
    /Unable to subscribe to market prices for ETHUSDT/,
    "A failed later-market subscription must abort startup instead of leaving an earlier market active.",
  )
  assert.deepEqual(calls, [
    "connect",
    "filters:BTCUSDT",
    "filters:ETHUSDT",
    "subscribe:user-data",
    "account:snapshot",
    "subscribe:book:BTCUSDT",
    "subscribe:BTCUSDT",
    "subscribe:book:ETHUSDT",
    "subscribe:ETHUSDT",
    "unsubscribe:book:BTCUSDT",
    "unsubscribe:book:ETHUSDT",
    "unsubscribe:BTCUSDT",
    "unsubscribe:user-data",
    "disconnect",
  ], "A failed ETHUSDT subscription must unsubscribe every attempted market stream before disconnecting.")
})
