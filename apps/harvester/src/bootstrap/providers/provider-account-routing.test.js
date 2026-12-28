import assert from "node:assert/strict"
import test from "node:test"
import {
  createMarketDataBrokerResolver,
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
