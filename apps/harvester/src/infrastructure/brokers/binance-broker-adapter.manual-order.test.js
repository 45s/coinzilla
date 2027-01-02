import assert from "node:assert/strict"
import test from "node:test"

import { createBinanceBrokerAdapter } from "./binance-broker-adapter.js"

const config = {
  apiKey: "test-key",
  apiSecret: "test-secret",
  tradingMode: "testnet",
}

function createClient({ calls, manualOrders, manualOrder, marketRules, bounds }) {
  const result = {
    ok: true,
    data: {},
  }
  return {
    connect: async () => result,
    disconnect: async () => result,
    createOrder: async () => result,
    cancelOrder: async () => result,
    getOpenOrders: async () => result,
    getFills: async () => result,
    getPrices: async () => result,
    getCandles: async () => result,
    getAccountSnapshot: async () => result,
    getSymbolFilters: async () => marketRules,
    getExchangeMarkets: async () => result,
    subscribeForPrices: async () => result,
    subscribeForCandles: async () => result,
    subscribeForBookTicker: async () => result,
    subscribeForUserData: async () => result,
    getCanonicalOrderHistory: async () => result,
    getCanonicalOrder: async () => result,
    getManualOpenOrders: async input => {
      calls.push(["getManualOpenOrders", input])
      return manualOrders
    },
    getManualOrder: async input => {
      calls.push(["getManualOrder", input])
      return manualOrder
    },
    getOrderPriceBounds: async input => {
      calls.push(["getOrderPriceBounds", input])
      return bounds
    },
  }
}

function createAdapterFixture() {
  const calls = []
  const manualOrders = {
    ok: true,
    data: [{ brokerOrderId: "101" }],
  }
  const manualOrder = {
    ok: true,
    data: { brokerOrderId: "101" },
  }
  const marketRules = {
    ok: true,
    data: {
      symbol: "BTCUSDT",
      tickSize: "0.01",
      stepSize: "0.0001",
    },
  }
  const bounds = {
    ok: true,
    data: {
      status: "SUPPORTED",
      symbol: "BTCUSDT",
      side: "BUY",
      minPrice: "64000",
      maxPrice: "66000",
    },
  }
  const client = createClient({
    calls,
    manualOrders,
    manualOrder,
    marketRules,
    bounds,
  })
  return {
    calls,
    manualOrders,
    manualOrder,
    marketRules,
    bounds,
    broker: createBinanceBrokerAdapter({
      config,
      brokerFactory: () => client,
    }),
  }
}

test("forwards Binance manual-order snapshots and market bounds through the Harvester adapter", async () => {
  const {
    broker,
    calls,
    manualOrders,
    manualOrder,
    marketRules,
    bounds,
  } = createAdapterFixture()

  assert.equal(await broker.getManualOpenOrders({ symbol: "BTCUSDT" }), manualOrders)
  assert.equal(await broker.getManualOrder({
    symbol: "BTCUSDT",
    orderId: "101",
  }), manualOrder)
  assert.equal(await broker.getManualMarketRules({ symbol: "BTCUSDT" }), marketRules)
  assert.equal(await broker.getOrderPriceBounds({
    symbol: "BTCUSDT",
    side: "BUY",
  }), bounds)
  assert.deepEqual(calls, [
    ["getManualOpenOrders", { symbol: "BTCUSDT" }],
    ["getManualOrder", {
      symbol: "BTCUSDT",
      orderId: "101",
    }],
    ["getOrderPriceBounds", {
      symbol: "BTCUSDT",
      side: "BUY",
    }],
  ])
})
