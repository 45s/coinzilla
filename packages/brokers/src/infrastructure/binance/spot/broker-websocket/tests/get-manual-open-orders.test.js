import assert from "node:assert/strict"
import { it } from "node:test"
import { BinanceSdkBroker } from "../broker.js"
import { createFakeRpcClient } from "../test-helpers/fake-broker-clients.js"

const createBroker = (handler) => {
  const broker = new BinanceSdkBroker({
    apiKey: "test-key",
    apiSecret: "test-secret",
    tradingMode: "testnet",
  })
  const rpc = createFakeRpcClient({ "openOrders.status": handler })
  broker.tradingConnection = rpc
  return { broker, rpc }
}

function createRawOrder(overrides = {}) {
  return {
    orderId: 42,
    symbol: "BTCUSDT",
    type: "LIMIT",
    side: "BUY",
    status: "PARTIALLY_FILLED",
    price: "10.25000000",
    origQty: "2.00000000",
    executedQty: "0.50000000",
    timeInForce: "GTC",
    ...overrides,
  }
}

it("returns exact manual open-order facts including time in force", async () => {
  const { broker, rpc } = createBroker(() => [createRawOrder()])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })

  assert.equal(rpc.calls[0].method, "openOrders.status", "Manual-order details must come from the signed authoritative open-orders endpoint.")
  assert.deepEqual(rpc.calls[0].params, { symbol: "BTCUSDT" }, "Manual-order reads must be scoped to the requested market.")
  assert.equal(result.ok, true, "A complete, identity-matched Binance LIMIT order must produce a successful manual-order snapshot.")
  assert.deepEqual(result.data, [{
    brokerOrderId: "42",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "PARTIALLY_FILLED",
    originalQuantity: "2.00000000",
    executedQuantity: "0.50000000",
    remainingQuantity: "1.50000000",
    limitPrice: "10.25000000",
    timeInForce: "GTC",
  }], "The normalized snapshot must preserve exact decimal strings and immutable execution semantics.")
})

it("preserves Binance GTD expiry without inventing a default", async () => {
  const expiry = 1_798_761_600_000
  const { broker } = createBroker(() => [createRawOrder({
    timeInForce: "GTD",
    goodTillDate: expiry,
  })])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })

  assert.equal(result.ok, true, "A valid GTD order with an explicit exchange expiry must be readable.")
  assert.equal(result.data[0].timeInForce, "GTD", "GTD must remain distinguishable from GTC when preparing a replacement.")
  assert.equal(result.data[0].expiryTime, expiry, "The exact exchange expiry must be carried into the replacement preview.")
})

it("fails closed when Binance omits time in force", async () => {
  const { broker } = createBroker(() => [createRawOrder({ timeInForce: undefined })])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })

  assert.equal(result.ok, false, "An order with missing time-in-force evidence must not be merge-eligible.")
  assert.match(result.errors[0].message, /time.?in.?force/i, "The failure must identify the missing execution-policy evidence.")
})

it("rejects an order whose symbol differs from the requested market", async () => {
  const { broker } = createBroker(() => [createRawOrder({ symbol: "ETHUSDT" })])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })

  assert.equal(result.ok, false, "A response containing another market must not be accepted as the requested manual-order snapshot.")
  assert.match(result.errors[0].message, /symbol/i, "The failure must identify the provider response identity mismatch.")
})

it("rejects malformed exact decimal quantities instead of coercing them", async () => {
  const { broker } = createBroker(() => [createRawOrder({ origQty: 2 })])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })

  assert.equal(result.ok, false, "Numeric quantity fields must be rejected because they cannot guarantee exchange decimal precision.")
  assert.match(result.errors[0].message, /decimal|string|quantity/i, "The failure must explain which exact quantity evidence is invalid.")
})
