import test from "node:test"
import assert from "node:assert/strict"
import { BrokerCapabilities } from "@coinzilla/entities"
import { createBinanceBrokerAdapter } from "./binance-broker-adapter.js"

const CLIENT_METHODS = [
  "connect",
  "disconnect",
  "createOrder",
  "cancelOrder",
  "getOpenOrders",
  "getFills",
  "getCanonicalOrderHistory",
  "getCanonicalOrder",
  "getAccountSnapshot",
  "getSymbolFilters",
  "getExchangeMarkets",
  "getPrices",
  "getCandles",
  "subscribeForPrices",
  "subscribeForCandles",
  "subscribeForBookTicker",
  "subscribeForUserData",
]

const config = Object.freeze({
  apiKey: "test-key",
  apiSecret: "test-secret",
  tradingMode: "testnet",
})

const createCapabilities = (status = "SUPPORTED") => new BrokerCapabilities({
  provider: "binance",
  product: "spot",
  environment: {
    selector: "tradingMode",
    supportedModes: ["testnet", "live"],
    selectedMode: "testnet",
    nodeEnvSelectsEndpoint: false,
  },
  capabilities: [{
    type: "OBSERVE_MARKET_STREAM_HEALTH",
    status,
    ...(status === "SUPPORTED"
      ? {
        method: "subscribeForPrices",
        guarantee: "Publishes normalized exchange-neutral market-stream health.",
      }
      : { reason: "This fixture intentionally does not provide the health guarantee." }),
  }],
})

function createClient({ capabilities } = {}) {
  const client = Object.fromEntries(CLIENT_METHODS.map((method) => [
    method,
    async () => undefined,
  ]))
  if (capabilities !== undefined) {
    client.capabilities = capabilities
  }
  return client
}

test("[binance-broker-adapter-capabilities.test.js] forwards the immutable #1366 capability declaration", () => {
  const capabilities = createCapabilities()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => createClient({ capabilities }),
  })

  assert.equal(broker.capabilities, capabilities,
    "The Harvester adapter must forward the exact capability declaration created by the Binance broker.")
  assert.equal(Object.isFrozen(broker.capabilities), true,
    "The adapter must preserve the broker package's immutable capability contract.")
})

test("[binance-broker-adapter-capabilities.test.js] rejects a client without an explicit market-health capability", () => {
  assert.throws(
    () => createBinanceBrokerAdapter({
      config,
      brokerFactory: () => createClient(),
    }),
    /OBSERVE_MARKET_STREAM_HEALTH/,
    "The adapter must reject a missing capability declaration rather than silently bypass the market-health contract.",
  )
})


test("[binance-broker-adapter-capabilities.test.js] rejects unsupported or unknown stream-health declarations", () => {
  for (const status of ["UNSUPPORTED", "UNKNOWN"]) {
    assert.throws(
      () => createBinanceBrokerAdapter({
        config,
        brokerFactory: () => createClient({ capabilities: createCapabilities(status) }),
      }),
      /OBSERVE_MARKET_STREAM_HEALTH.*SUPPORTED/,
      `A Binance adapter must not start with ${status} stream-health capability.`,
    )
  }
})
