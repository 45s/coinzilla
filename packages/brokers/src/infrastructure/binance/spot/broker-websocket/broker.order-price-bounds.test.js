import assert from "node:assert/strict"
import test from "node:test"
import { BinanceWebSocketBroker } from "./broker.js"
import { createFakeRpcClient } from "./test-helpers/fake-broker-clients.js"

function createBroker(handlers) {
  const broker = new BinanceWebSocketBroker({
    apiKey: "test-key",
    apiSecret: "test-secret",
    tradingMode: "testnet",
  })
  const rpc = createFakeRpcClient(handlers)
  broker.tradingConnection = rpc
  return {
    broker,
    rpc,
  }
}

test("getOrderPriceBounds resolves side-specific bounds from the live reference price", async () => {
  const { broker, rpc } = createBroker({
    exchangeInfo: () => ({
      symbols: [{
        symbol: "ADAUSDT",
        filters: [{
          filterType: "PERCENT_PRICE_BY_SIDE",
          bidMultiplierUp: "1.2",
          bidMultiplierDown: "0.8",
          askMultiplierUp: "1.1",
          askMultiplierDown: "0.9",
          avgPriceMins: 5,
        }],
      }],
    }),
    referencePrice: () => ({
      symbol: "ADAUSDT",
      referencePrice: "10",
      timestamp: 1_700_000_000_000,
    }),
  })

  const result = await broker.getOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    status: "SUPPORTED",
    symbol: "ADAUSDT",
    side: "SELL",
    minPrice: "9",
    maxPrice: "11",
    observedAt: 1_700_000_000_000,
    source: "REFERENCE_PRICE",
  })
  assert.deepEqual(rpc.calls.map(({ method }) => method), [
    "exchangeInfo",
    "referencePrice",
  ])
})

test("getOrderPriceBounds uses the exact filter average window when reference price is absent", async () => {
  const noReferencePrice = Object.assign(
    new Error("Reference price unavailable"),
    { code: -2043 },
  )
  const { broker, rpc } = createBroker({
    exchangeInfo: () => ({
      symbols: [{
        symbol: "ADAUSDT",
        filters: [{
          filterType: "PERCENT_PRICE",
          multiplierUp: "1.2",
          multiplierDown: "0.8",
          avgPriceMins: 5,
        }],
      }],
    }),
    referencePrice: () => {
      throw noReferencePrice
    },
    avgPrice: () => ({
      symbol: "ADAUSDT",
      mins: 5,
      price: "10",
      closeTime: 1_700_000_000_123,
    }),
  })

  const result = await broker.getOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.minPrice, "8")
  assert.equal(result.data.maxPrice, "12")
  assert.equal(result.data.source, "AVERAGE_PRICE")
  assert.deepEqual(rpc.calls.map(({ method }) => method), [
    "exchangeInfo",
    "referencePrice",
    "avgPrice",
  ])
})

test("getOrderPriceBounds fails closed when authoritative reference data cannot be resolved", async () => {
  const { broker } = createBroker({
    exchangeInfo: () => ({
      symbols: [{
        symbol: "ADAUSDT",
        filters: [{
          filterType: "PERCENT_PRICE",
          multiplierUp: "1.2",
          multiplierDown: "0.8",
          avgPriceMins: 1,
        }],
      }],
    }),
    referencePrice: () => {
      const error = new Error("Reference price unavailable")
      error.code = -2043
      throw error
    },
    avgPrice: () => ({
      symbol: "ADAUSDT",
      mins: 5,
      price: "10",
      closeTime: 1_700_000_000_123,
    }),
  })

  const result = await broker.getOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].name, "BinanceSpotOrderPriceBoundsResolutionError")
  assert.equal(result.errors[0].code, "ORDER_PRICE_BOUNDS_UNAVAILABLE")
  assert.equal(result.errors[0].context.symbol, "ADAUSDT")
  assert.equal(result.errors[0].context.causeName, "TypeError")
  assert.ok(result.errors[0].cause instanceof TypeError)
})
