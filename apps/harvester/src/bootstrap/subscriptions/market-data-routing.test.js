import assert from "node:assert/strict"
import test from "node:test"
import {
  MarketDataRoutingError,
  MARKET_DATA_ROUTING_ERROR_CODES,
} from "./market-data-routing-error.js"

import {
  getMarketDataRouteIdentity,
  resolveMarketDataBroker,
} from "./market-data-routing.js"

function createBroker(overrides = {}) {
  return {
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
    ...overrides,
  }
}

test("market-data routing resolves the selected broker and validates configured identity", () => {
  const broker = createBroker()
  const context = {
    broker: createBroker({ providerInstanceId: "default" }),
    getMarketDataBroker: ({ symbol }) => {
      assert.equal(symbol, "BTCUSDT")
      return broker
    },
    marketDataProviderIdentities: {
      BTCUSDT: {
        providerInstanceId: "binance-primary",
        providerType: "binance",
        accountId: "account-1",
        environment: "testnet",
      },
    },
  }

  const resolved = resolveMarketDataBroker({
    context,
    symbol: "BTCUSDT",
  })

  assert.equal(resolved.broker, broker)
  assert.deepEqual(resolved.sourceIdentity, {
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
  })
})

test("market-data routing rejects a broker that violates configured account identity", () => {
  const context = {
    broker: createBroker({
      accountId: "other-account",
    }),
    marketDataProviderIdentities: {
      BTCUSDT: {
        providerInstanceId: "binance-primary",
        providerType: "binance",
        accountId: "account-1",
        environment: "testnet",
      },
    },
  }

  assert.throws(
    () => resolveMarketDataBroker({
      context,
      symbol: "BTCUSDT",
    }),
    (error) => error instanceof MarketDataRoutingError &&
      error.code === MARKET_DATA_ROUTING_ERROR_CODES.SOURCE_IDENTITY_MISMATCH,
    "A configured account identity mismatch must use its stable routing error.",
  )
})

test("market-data route identity reflects the selected provider rather than the default broker", () => {
  const identity = getMarketDataRouteIdentity({
    context: {
      providerInstanceId: "default-provider",
      brokerName: "default",
    },
    symbol: "BTCUSDT",
    resolvedSource: {
      sourceIdentity: {
        providerInstanceId: "binance-primary",
        providerType: "binance",
      },
    },
  })

  assert.deepEqual(identity, {
    providerInstanceId: "binance-primary",
    brokerName: "binance",
  })
})


test("rejects missing market-data brokers and falls back to configured route identity", () => {
  assert.throws(
    () => resolveMarketDataBroker({
      context: {},
      symbol: "BTCUSDT",
    }),
    (error) => error instanceof MarketDataRoutingError &&
      error.code === MARKET_DATA_ROUTING_ERROR_CODES.BROKER_UNAVAILABLE,
    "A missing market-data broker must use its stable routing error.",
  )
  const identity = getMarketDataRouteIdentity({
    context: {
      marketDataSources: { BTCUSDT: "binance-secondary" },
      marketDataProviderTypes: { BTCUSDT: "binance" },
      brokerName: "default",
    },
    symbol: "BTCUSDT",
  })
  assert.deepEqual(identity, { providerInstanceId: "binance-secondary",
    brokerName: "binance" })
  const { broker,
    sourceIdentity } = resolveMarketDataBroker({ context: { broker: createBroker() },
    symbol: "BTCUSDT" })
  assert.equal(broker.providerInstanceId, "binance-primary")
  assert.equal(sourceIdentity.environment, "testnet")
})
