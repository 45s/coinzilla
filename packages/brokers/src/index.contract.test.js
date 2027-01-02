import assert from "node:assert/strict"
import test from "node:test"

import * as brokers from "./index.js"

test("package entry point exposes only the supported public contracts", () => {
  assert.deepEqual(Object.keys(brokers).sort(), [
    "BROKER_CAPABILITY_STATUSES",
    "BROKER_CAPABILITY_TYPES",
    "BROKER_COMPATIBILITY_METHODS",
    "BROKER_ERROR_CODES",
    "BROKER_METHODS",
    "BROKER_MUTATION_OUTCOMES",
    "BROKER_OPTIONAL_METHODS",
    "BinanceWebSocketBroker",
    "BinanceWebSocketConfig",
    "BinanceSpotManualOrderSnapshotError",
    "BitunixFuturesBroker",
    "BitunixFuturesConfig",
    "BitunixFuturesWebSocketClient",
    "BitunixSpotBroker",
    "BitunixSpotConfig",
    "BitunixSpotWebSocketClient",
    "BitunixWebSocketError",
    "Broker",
    "BrokerCapabilities",
    "BrokerUnsupportedOperationError",
    "assertBrokerContract",
    "brokerCapabilitiesErrMsgs",
    "getBrokerMutationOutcome",
    "normalizeBinanceId",
  ])
})

test("public Binance broker can be constructed without opening network connections", () => {
  const broker = new brokers.BinanceWebSocketBroker({
    apiKey: "contract-test-key",
    apiSecret: "contract-test-secret",
    tradingMode: "testnet",
  })

  for (const method of [
    "connect",
    "disconnect",
    "getAssets",
    "getBalances",
    "getAccountSnapshot",
    "getOpenOrders",
    "getManualOpenOrders",
    "getManualOrder",
    "getOrder",
    "createOrder",
    "cancelOrder",
    "cancelAllOpenOrders",
    "getPrices",
    "subscribeForPrices",
    "subscribeForUserData",
  ]) {
    assert.equal(typeof broker[method], "function", `expected public method ${method}()`)
  }
})

test("both public broker facades implement the same exchange-neutral method surface", () => {
  const brokersUnderTest = [
    new brokers.BinanceWebSocketBroker({
      apiKey: "contract-test-key",
      apiSecret: "contract-test-secret",
      tradingMode: "testnet",
    }),
    new brokers.BitunixSpotBroker({
      apiKey: "contract-test-key",
      apiSecret: "contract-test-secret",
      tradingMode: "live",
    }),
    new brokers.BitunixFuturesBroker({
      config: new brokers.BitunixFuturesConfig({
        apiKey: "contract-test-key",
        apiSecret: "contract-test-secret",
        tradingMode: "live",
      }),
    }),
  ]
  const methods = [
    ...brokers.BROKER_METHODS,
    ...brokers.BROKER_COMPATIBILITY_METHODS,
  ]

  for (const broker of brokersUnderTest) {
    assert.equal(brokers.assertBrokerContract({ broker }), broker)
    for (const method of methods) {
      assert.equal(typeof broker[method], "function", `expected common broker method ${method}()`)
    }
    assert.ok(broker.capabilities instanceof brokers.BrokerCapabilities)
    assert.equal(broker.capabilities.provider, broker instanceof brokers.BinanceWebSocketBroker ? "binance" : "bitunix")
  }
})

test("Bitunix polling reconciliation remains private to the provider implementation", () => {
  assert.equal(brokers.BitunixSpotReconciler, undefined)
})

test("public Bitunix Spot WebSocket client is independently constructible without connecting", () => {
  const client = new brokers.BitunixSpotWebSocketClient({
    apiKey: "contract-test-key",
    apiSecret: "contract-test-secret",
    transportFactory: () => ({
      connect: async () => {},
      send: () => {},
      close: async () => {},
      onMessage: () => () => {},
      onClose: () => () => {},
      onError: () => () => {},
    }),
  })

  assert.equal(client.state, "idle", "constructing the public RPC client must not open a network connection")
  assert.equal(typeof client.getLastPrice, "function", "public market RPC methods must be exposed")
  assert.equal(typeof client.getAccount, "function", "private read-only RPC methods must be exposed")
  assert.equal(typeof client.placeOrder, "undefined", "the RPC client must not expose order mutation methods")
})

test("public Bitunix Futures WebSocket client is independently constructible without connecting", () => {
  const client = new brokers.BitunixFuturesWebSocketClient({
    channelType: "public",
    transportFactory: () => ({
      connect: async () => {},
      send: () => {},
      close: async () => {},
      onMessage: () => () => {},
      onClose: () => () => {},
      onError: () => () => {},
    }),
  })

  assert.equal(client.state, "idle")
  assert.equal(client.authenticated, false)
})
