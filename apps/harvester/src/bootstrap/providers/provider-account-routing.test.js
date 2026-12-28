import assert from "node:assert/strict"
import test from "node:test"
import {
  assertExecutionAndMarketDataEnvironments,
  createMarketDataBrokerResolver,
  createMarketDataProviderBySymbol,
  createProviderAccountExecutionInput,
  createRequiredCapabilitiesByProvider,
  resolveProviderAccountRouting,
} from "./provider-account-routing.js"

const provider = {
  providerInstanceId: "primary",
  providerType: "binance",
  accountId: "account-primary",
  environment: "testnet",
}

const appConfig = {
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      pairs: {
        BTCUSDT: {
          enabled: true,
          broker: "binance",
          tradingEnvironment: "testnet",
        },
      },
    },
  },
  executionRouting: {
    routes: [{
      strategyId: "CG_coinGrabber",
      symbol: "BTCUSDT",
      providerInstanceId: "primary",
    }],
  },
  marketDataRouting: {
    routes: [{
      symbol: "BTCUSDT",
      providerInstanceId: "primary",
    }],
  },
}

test("provider routing resolves execution ownership separately from market-data ownership", () => {
  const routing = resolveProviderAccountRouting({
    appConfig,
    providers: [provider],
  })

  assert.deepEqual(routing.executionSymbolsByProvider.get("primary"), ["BTCUSDT"], "Execution symbols must be assigned to the selected provider account.")
  assert.deepEqual(routing.marketDataSymbolsByProvider.get("primary"), ["BTCUSDT"], "Market-data subscriptions must be resolved independently for the same provider.")
  assert.equal(routing.marketDataProviderBySymbol.get("BTCUSDT"), "primary", "The symbol lookup must preserve its explicit market-data provider.")
})

test("provider capabilities include only the operations required by assigned routes", () => {
  const required = createRequiredCapabilitiesByProvider({
    providers: [provider],
    executionSymbolsByProvider: new Map([["primary", ["BTCUSDT"]]]),
    marketDataSymbolsByProvider: new Map([["primary", ["BTCUSDT"]]]),
  }).get("primary")

  assert.ok(required.includes("PLACE_LIMIT_ORDER"), "An account with execution routes must require order placement capability.")
  assert.ok(required.includes("CANCEL_ORDER"), "An account with execution routes must require cancellation capability.")
  assert.ok(required.includes("READ_CANDLES"), "An account with market-data routes must require candle capability.")
  assert.ok(required.includes("READ_ACCOUNT_SNAPSHOT"), "Every configured account must require account snapshot capability.")
})

test("market-data broker resolver fails closed when a configured provider is unavailable", () => {
  const resolveBroker = createMarketDataBrokerResolver({
    providerBrokers: new Map(),
    marketDataProviderBySymbol: new Map([["BTCUSDT", "primary"]]),
  })

  assert.throws(
    () => resolveBroker({ symbol: "BTCUSDT" }),
    (error) => error.code === "HARVESTER_MARKET_DATA_PROVIDER_UNAVAILABLE",
    "A missing broker adapter for an explicitly routed symbol must not fall back to another provider.",
  )
})


test("rejects a symbol assigned to multiple market-data providers", () => {
  assert.throws(
    () => createMarketDataProviderBySymbol({
      marketDataSymbolsByProvider: new Map([
        ["primary", ["BTCUSDT"]],
        ["secondary", ["BTCUSDT"]],
      ]),
    }),
    /more than one configured source/,
    "A symbol must not be assigned to multiple market-data providers.",
  )
})

test("rejects an execution route without a configured market-data provider", () => {
  assert.throws(
    () => assertExecutionAndMarketDataEnvironments({
      providers: [provider],
      executionSymbolsByProvider: new Map([["primary", ["BTCUSDT"]]]),
      marketDataProviderBySymbol: new Map([["BTCUSDT", "missing"]]),
    }),
    /unknown source provider/,
    "Execution routing must not proceed when the configured market-data source is unavailable.",
  )
})

test("rejects execution and market-data providers from different environments", () => {
  const liveProvider = {
    ...provider,
    providerInstanceId: "live",
    environment: "live",
  }

  assert.throws(
    () => assertExecutionAndMarketDataEnvironments({
      providers: [provider, liveProvider],
      executionSymbolsByProvider: new Map([["primary", ["BTCUSDT"]]]),
      marketDataProviderBySymbol: new Map([["BTCUSDT", "live"]]),
    }),
    /must use the same trading environment/,
    "Execution and market-data ownership for a market must share its trading environment.",
  )
})

test("rejects execution metadata when its market-data source is missing", () => {
  assert.throws(
    () => createProviderAccountExecutionInput({
      provider,
      providers: [provider],
      appConfig: {},
      executionSymbolsByProvider: new Map([["primary", ["BTCUSDT"]]]),
      marketDataProviderBySymbol: new Map([["BTCUSDT", "missing"]]),
    }),
    /unknown source provider/,
    "Provider execution input must not invent metadata for an unknown market-data source.",
  )
})

test("returns no execution routes for a provider without configured route ownership", () => {
  const externalProvider = {
    ...provider,
    providerInstanceId: "external",
  }
  const input = createProviderAccountExecutionInput({
    provider: externalProvider,
    providers: [provider],
    appConfig: {},
    executionSymbolsByProvider: new Map([["external", ["BTCUSDT"]]]),
    marketDataProviderBySymbol: new Map([["BTCUSDT", "primary"]]),
  })

  assert.deepEqual(input.executionRoutes, [], "A provider absent from the route map must receive no execution routes.")
})
