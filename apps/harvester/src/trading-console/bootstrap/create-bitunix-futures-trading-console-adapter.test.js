import assert from "node:assert/strict"
import test from "node:test"
import { BitunixFuturesConfig } from "@coinzilla/brokers"
import { createBitunixFuturesTradingConsoleAdapter } from "./create-bitunix-futures-trading-console-adapter.js"

const credentials = {
  BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED: "true",
  BITUNIX_FUTURES_API_KEY: "key",
  BITUNIX_FUTURES_API_SECRET: "secret",
}

function createBrokerPort() {
  return {
    isUserDataReady: false,
    async connect() {},
    async disconnect() {},
  }
}

test("disabled console and missing credentials stay unavailable without constructing a broker", async () => {
  let constructed = false
  const disabled = createBitunixFuturesTradingConsoleAdapter({
    env: {},
    brokerFactory: () => {
      constructed = true
      return createBrokerPort()
    },
  })
  assert.equal(disabled.available, false)
  assert.equal(constructed, false)
  assert.equal(disabled.getStatus().available, false)
  assert.equal((await disabled.getWorkspace()).ok, false)
  assert.equal((await disabled.reconcile()).ok, false)
  assert.equal((await disabled.placeOrder({})).mutationOutcome, "NOT_SENT")
  await disabled.close()

  const missingCredentials = createBitunixFuturesTradingConsoleAdapter({
    env: { BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED: "true" },
    brokerFactory: () => {
      constructed = true
      return createBrokerPort()
    },
  })
  assert.equal(missingCredentials.available, false)
  assert.equal(constructed, false)
})

test("invalid configuration and broker construction failures remain isolated", () => {
  let constructed = false
  const invalidConfiguration = createBitunixFuturesTradingConsoleAdapter({
    env: null,
    brokerFactory: () => {
      constructed = true
      return createBrokerPort()
    },
  })
  assert.equal(invalidConfiguration.available, false)
  assert.equal(constructed, false)
  assert.match(invalidConfiguration.getStatus().reason, /configuration is invalid/)

  const constructionFailure = createBitunixFuturesTradingConsoleAdapter({
    env: credentials,
    brokerFactory: () => {
      throw new Error("broker construction failed")
    },
  })
  assert.equal(constructionFailure.available, false)
  assert.match(constructionFailure.getStatus().reason, /broker construction failed/)
})

test("constructs the LIVE broker and passes the independent live-order opt-in", () => {
  let receivedConfig
  const adapter = createBitunixFuturesTradingConsoleAdapter({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: ({ config }) => {
      receivedConfig = config
      return createBrokerPort()
    },
  })

  assert.equal(receivedConfig instanceof BitunixFuturesConfig, true)
  assert.equal(receivedConfig.tradingMode, "live")
  assert.equal(receivedConfig.allowLiveOrderMutations, true)
  assert.equal(adapter.getStatus().allowLiveOrderMutations, true)
})

test("keeps live order mutation disabled unless explicitly opted in", () => {
  const adapter = createBitunixFuturesTradingConsoleAdapter({
    env: credentials,
    brokerFactory: () => createBrokerPort(),
  })
  assert.equal(adapter.getStatus().allowLiveOrderMutations, false)
})

test("translates Bitunix broker error codes into the neutral Futures application error contract", async () => {
  const adapter = createBitunixFuturesTradingConsoleAdapter({
    env: credentials,
    brokerFactory: () => ({
      async connect() {},
      async disconnect() {},
      async getExchangeMarkets() {
        return {
          ok: false,
          errors: [{
            code: "BITUNIX_PRIVATE_MARKET_CATALOG_REJECTED",
            message: "The private market catalog request failed.",
          }],
        }
      },
    }),
  })
  assert.equal(await adapter.start(), false,
    "A failed provider market read must fail console startup closed.")
  assert.equal(adapter.getStatus().startupError.code, "TRADING_CONSOLE_PROVIDER_OPERATION_FAILED",
    "Provider-specific error codes must be translated before reaching the generic application boundary.")
  await adapter.close()
})
