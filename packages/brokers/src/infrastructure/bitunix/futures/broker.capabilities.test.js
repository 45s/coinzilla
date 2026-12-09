import assert from "node:assert/strict"
import test from "node:test"

import { Broker } from "../../../index.js"

const broker = new Broker({
  provider: "bitunix-futures",
  apiKey: "bitunix-futures-capabilities-test-key",
  apiSecret: "bitunix-futures-capabilities-test-secret",
  tradingMode: "live",
})

test("Bitunix Futures unsupported common operations explain their Futures-specific alternatives", async () => {
  const cases = [
    ["getAccountSnapshot", /no atomic.*snapshot|source timestamp/i],
    ["getServerTime", /does not document.*server-time endpoint/i],
    ["getOrder", /getCanonicalOrder/i],
    ["getOrderHistory", /getCanonicalOrderHistory/i],    ["createOrder", /createFuturesOrder/i],
    ["createCanonicalOrder", /tradeSide.*positionId.*reduceOnly/i],
    ["subscribeForCandles", /candle open timestamp.*getCandles/i],
  ]
  for (const [method, reason] of cases) {
    const result = await broker[method]()
    assert.equal(result.ok, false, `${method} must fail closed`)
    assert.match(result.errors[0].message, reason, `${method} must explain its actual limitation and alternative`)
  }
})

test("Bitunix Futures capability declarations match implemented operations and explicit mutation gates", () => {
  const { capabilities } = broker
  assert.equal(capabilities.provider, "bitunix")
  assert.equal(capabilities.product, "futures")
  assert.deepEqual(capabilities.environment.supportedModes, ["live"])

  for (const type of [
    "READ_BALANCES",
    "READ_CANONICAL_ORDER",
    "READ_CANONICAL_ORDER_HISTORY",
    "READ_TRADE_HISTORY",
    "SUBSCRIBE_MARKET_PRICES",
    "SUBSCRIBE_BOOK_TICKER",
    "SUBSCRIBE_USER_DATA",
    "OBSERVE_USER_DATA",
  ]) {
    assert.equal(capabilities.getStatus({ type }), "SUPPORTED", `${type} should be supported`)
  }

  for (const type of [
    "READ_ACCOUNT_SNAPSHOT",
    "READ_SERVER_TIME",
    "READ_ORDER",
    "READ_ORDER_HISTORY",
  ]) {
    assert.equal(capabilities.getStatus({ type }), "UNSUPPORTED", `${type} must match the runtime's explicit unsupported result`)
    assert.ok(capabilities.getCapability({ type }).reason, `${type} must explain its semantic limitation`)
  }

  for (const type of [
    "READ_COMPLETE_FILL_HISTORY",
    "RECOVER_USER_DATA_SESSION",
    "RECOVER_PROCESS_RESTART",
      ]) {
    assert.equal(capabilities.getStatus({ type }), "UNKNOWN", `${type} must not overstate completeness`)
  }

  for (const type of ["READ_OPEN_ORDERS", "SUBSCRIBE_CANDLES"]) {
    assert.equal(capabilities.getStatus({ type }), "UNSUPPORTED", `${type} must be explicitly unavailable through the common contract`)
    assert.ok(capabilities.getCapability({ type }).reason, `${type} must explain its unsupported common projection`)
  }

  for (const type of ["PLACE_LIMIT_ORDER", "PLACE_MARKET_ORDER"]) {
    const capability = capabilities.getCapability({ type })
    assert.equal(capability.status, "SUPPORTED")
    assert.equal(capability.method, "createFuturesOrder")
    assert.ok(capability.conditions.includes("allowLiveOrderMutations === true"))
  }

  const cancelOrder = capabilities.getCapability({
    type: "CANCEL_ORDER",
  })
  assert.equal(cancelOrder.status, "SUPPORTED")
  assert.equal(cancelOrder.method, "cancelOrder")
  assert.ok(cancelOrder.conditions.includes("allowLiveOrderMutations === true"))

  const cancelAllOrders = capabilities.getCapability({
    type: "CANCEL_ALL_ORDERS",
  })
  assert.equal(cancelAllOrders.status, "SUPPORTED")
  assert.equal(cancelAllOrders.method, "cancelAllOpenOrders")
  assert.ok(cancelAllOrders.conditions.includes("allowLiveOrderMutations === true"))

  const userData = capabilities.getCapability({
    type: "SUBSCRIBE_USER_DATA",
  })
  assert.match(userData.limitation, /no canonical event, replay cursor, sequence number or replay guarantee is claimed/i)
})


test("Bitunix Futures broker forwards its UID-scoped rate-limit coordinator to the REST client", () => {
  const coordinator = {
    reserve: async () => 0,
  }
  let restClientOptions
  const coordinatorBroker = new Broker({
    provider: "bitunix-futures",
    apiKey: "bitunix-futures-coordinator-wiring-key",
    apiSecret: "bitunix-futures-coordinator-wiring-secret",
    tradingMode: "live",
    providerOptions: {
      rateLimitScope: "uid-scope-broker-wiring",
      dependencies: {
        rateLimitCoordinator: coordinator,
        restClientFactory: (options) => {
          restClientOptions = options
          return {}
        },
      },
    },
  })

  assert.ok(coordinatorBroker, "the Futures broker must still construct when a coordinator is injected")
  assert.equal(restClientOptions.config.rateLimitScope, "uid-scope-broker-wiring", "the configured UID scope must reach the REST client configuration")
  assert.strictEqual(restClientOptions.rateLimitCoordinator, coordinator, "the injected coordinator must reach the REST transport without being copied or wrapped")
})
