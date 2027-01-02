import assert from "node:assert/strict"
import test from "node:test"

import { BinanceWebSocketBroker } from "../broker.js"
import { createFakeRpcClient } from "../test-helpers/fake-broker-clients.js"

const order = Object.freeze({
  symbol: "BTCUSDT",
  orderId: 101,
  clientOrderId: "merge-source-101",
  price: "65000.12500000",
  origQty: "0.01000000",
  executedQty: "0.00400000",
  status: "PARTIALLY_FILLED",
  type: "LIMIT",
  side: "BUY",
  timeInForce: "GTC",
  icebergQty: "0.00000000",
  selfTradePreventionMode: "NONE",
})

function createBroker(handler) {
  const broker = new BinanceWebSocketBroker({
    apiKey: "test-key",
    apiSecret: "test-secret",
    tradingMode: "testnet",
  })
  const rpc = createFakeRpcClient({
    "openOrders.status": handler,
    "order.status": handler,
  })
  broker.tradingConnection = rpc
  return {
    broker,
    rpc,
  }
}

test("getOrderPriceBounds preserves the requested symbol and side even when no dynamic filter applies", async () => {
  const broker = new BinanceWebSocketBroker({
    apiKey: "test-key",
    apiSecret: "test-secret",
    tradingMode: "testnet",
  })
  const rpc = createFakeRpcClient({
    exchangeInfo: () => ({
      symbols: [{
        symbol: "BTCUSDT",
        filters: [],
      }],
    }),
  })
  broker.tradingConnection = rpc

  const result = await broker.getOrderPriceBounds({
    symbol: "BTCUSDT",
    side: "BUY",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.status, "NOT_APPLICABLE")
  assert.equal(result.data.symbol, "BTCUSDT")
  assert.equal(result.data.side, "BUY")
})

test("getOrderPriceBounds returns current side-specific bounds with exact request identity", async () => {
  const broker = new BinanceWebSocketBroker({
    apiKey: "test-key",
    apiSecret: "test-secret",
    tradingMode: "testnet",
  })
  const rpc = createFakeRpcClient({
    exchangeInfo: () => ({
      symbols: [{
        symbol: "BTCUSDT",
        filters: [{
          filterType: "PERCENT_PRICE_BY_SIDE",
          bidMultiplierDown: "0.9",
          bidMultiplierUp: "1.1",
          askMultiplierDown: "0.8",
          askMultiplierUp: "1.2",
          avgPriceMins: 1,
        }],
      }],
    }),
    referencePrice: () => {
      throw Object.assign(new Error("reference price not available"), {
        code: -2043,
      })
    },
    avgPrice: () => ({
      mins: 1,
      price: "100",
      closeTime: Date.now(),
    }),
  })
  broker.tradingConnection = rpc

  const result = await broker.getOrderPriceBounds({
    symbol: "BTCUSDT",
    side: "BUY",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.status, "SUPPORTED")
  assert.equal(result.data.symbol, "BTCUSDT")
  assert.equal(result.data.side, "BUY")
  assert.equal(result.data.minPrice, "90")
  assert.equal(result.data.maxPrice, "110")
})

test("getManualOpenOrders requests one symbol and preserves exact order attributes", async () => {
  const { broker, rpc } = createBroker(() => [order])
  const result = await broker.getManualOpenOrders({ symbol: "btcusdt" })

  assert.deepEqual(rpc.calls[0], {
    method: "openOrders.status",
    params: { symbol: "BTCUSDT" },
    options: { signed: true },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data[0].brokerOrderId, "101")
  assert.equal(result.data[0].remainingQuantity, "0.00600000")
  assert.equal(result.data[0].timeInForce, "GTC")
  assert.deepEqual(result.data[0].executionPolicy, { selfTradePreventionMode: "NONE" })
})

test("getManualOpenOrders rejects duplicate broker order identities", async () => {
  const { broker } = createBroker(() => [order, order])
  const result = await broker.getManualOpenOrders({ symbol: "BTCUSDT" })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "BINANCE_SPOT_MANUAL_ORDER_SNAPSHOT_INVALID")
  assert.match(result.errors[0].message, /duplicate order IDs/)
})

test("getManualOrder verifies requested symbol and order ID on the signed detail read", async () => {
  const { broker, rpc } = createBroker(() => order)
  const result = await broker.getManualOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  })

  assert.deepEqual(rpc.calls[0], {
    method: "order.status",
    params: {
      symbol: "BTCUSDT",
      orderId: 101,
    },
    options: { signed: true },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.clientOrderId, "merge-source-101")
})

test("getManualOrder rejects a response for a different broker order ID", async () => {
  const { broker } = createBroker(() => ({
    ...order,
    orderId: 202,
  }))
  const result = await broker.getManualOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "BINANCE_SPOT_MANUAL_ORDER_SNAPSHOT_INVALID")
  assert.match(result.errors[0].message, /requested order ID/)
})

test("getManualOrder reports a missing order as an explicit null observation", async () => {
  const { broker } = createBroker(() => {
    throw Object.assign(new Error("Order does not exist"), {
      code: -2013,
      method: "order.status",
    })
  })
  const result = await broker.getManualOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  })
  assert.deepEqual(result, {
    ok: true,
    data: null,
  })
})
