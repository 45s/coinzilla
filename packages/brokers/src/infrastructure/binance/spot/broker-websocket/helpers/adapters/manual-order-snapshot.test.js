import assert from "node:assert/strict"
import test from "node:test"

import { adaptBinanceManualOrder } from "./manual-order-snapshot.js"

const validOrder = Object.freeze({
  symbol: "BTCUSDT",
  orderId: 9001,
  clientOrderId: "manual-order-9001",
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

test("adapts a Binance Spot manual order with exact remaining quantity and execution policy", () => {
  assert.deepEqual(adaptBinanceManualOrder({
    order: validOrder,
    symbol: "BTCUSDT",
  }), {
    brokerOrderId: "9001",
    clientOrderId: "manual-order-9001",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "PARTIALLY_FILLED",
    originalQuantity: "0.01000000",
    executedQuantity: "0.00400000",
    remainingQuantity: "0.00600000",
    limitPrice: "65000.12500000",
    timeInForce: "GTC",
    executionPolicy: {
      selfTradePreventionMode: "NONE",
    },
  })
})

test("rejects missing time-in-force instead of assuming GTC", () => {
  const order = { ...validOrder }
  delete order.timeInForce
  assert.throws(
    () => adaptBinanceManualOrder({
      order,
      symbol: "BTCUSDT",
    }),
    /timeInForce/,
  )
})

test("rejects an order whose response symbol does not match the request", () => {
  assert.throws(
    () => adaptBinanceManualOrder({
      order: validOrder,
      symbol: "ETHUSDT",
    }),
    /symbol does not match/,
  )
})

test("rejects a mismatched requested broker order ID", () => {
  assert.throws(
    () => adaptBinanceManualOrder({
      order: validOrder,
      symbol: "BTCUSDT",
      orderId: "999",
    }),
    /requested order ID/,
  )
})

test("accepts zero-valued optional Binance fields with fixed decimal precision", () => {
  const adapted = adaptBinanceManualOrder({
    order: {
      ...validOrder,
      stopPrice: "0.00000000",
      icebergQty: "0.00000000",
    },
    symbol: "BTCUSDT",
  })
  assert.equal(adapted.brokerOrderId, "9001")
})

test("rejects OCO/OTO linked orders and smart-routed orders", () => {
  assert.throws(
    () => adaptBinanceManualOrder({
      order: {
        ...validOrder,
        orderListId: 42,
      },
      symbol: "BTCUSDT",
    }),
    /linked order list/,
  )
  assert.throws(
    () => adaptBinanceManualOrder({
      order: {
        ...validOrder,
        contingencyType: "OCO",
      },
      symbol: "BTCUSDT",
    }),
    /contingency semantics/,
  )
  assert.throws(
    () => adaptBinanceManualOrder({
      order: {
        ...validOrder,
        usedSor: true,
      },
      symbol: "BTCUSDT",
    }),
    /smart-order-routing/,
  )
})

test("rejects malformed or inconsistent exact quantities", () => {
  assert.throws(
    () => adaptBinanceManualOrder({
      order: {
        ...validOrder,
        executedQty: "not-a-decimal",
      },
      symbol: "BTCUSDT",
    }),
    /executedQty/,
  )
  assert.throws(
    () => adaptBinanceManualOrder({
      order: {
        ...validOrder,
        executedQty: "0.011",
      },
      symbol: "BTCUSDT",
    }),
    /exceeds original quantity/,
  )
})

test("rejects iceberg, conditional and strategy-managed order semantics", () => {
  for (const patch of [
    { icebergQty: "0.001" },
    { stopPrice: "64000" },
    { trailingDelta: 10 },
    { strategyId: 17 },
    { strategyType: 1000001 },
  ]) {
    assert.throws(
      () => adaptBinanceManualOrder({
        order: {
          ...validOrder,
          ...patch,
        },
        symbol: "BTCUSDT",
      }),
      /unsupported immutable execution/,
    )
  }
})

test("preserves a non-GTC time-in-force for the merge use case to reject explicitly", () => {
  const order = adaptBinanceManualOrder({
    order: {
      ...validOrder,
      timeInForce: "IOC",
    },
    symbol: "BTCUSDT",
  })
  assert.equal(order.timeInForce, "IOC")
})
