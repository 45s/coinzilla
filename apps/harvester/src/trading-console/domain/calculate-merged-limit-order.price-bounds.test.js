import assert from "node:assert/strict"
import test from "node:test"

import { calculateMergedLimitOrder } from "./calculate-merged-limit-order.js"

const orders = [
  {
    brokerOrderId: "101",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    timeInForce: "GTC",
    originalQuantity: "0.001",
    executedQuantity: "0",
    remainingQuantity: "0.001",
    limitPrice: "65000",
  },
  {
    brokerOrderId: "102",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    timeInForce: "GTC",
    originalQuantity: "0.001",
    executedQuantity: "0",
    remainingQuantity: "0.001",
    limitPrice: "66000",
  },
]

const marketRules = {
  tickSize: "0.01",
  stepSize: "0.00001",
  minQuantity: "0.00001",
  minNotional: "5",
}

test("rejects an exact weighted replacement price below the current exchange minimum", () => {
  assert.throws(
    () => calculateMergedLimitOrder({
      orders,
      marketRules: {
        ...marketRules,
        minPrice: "65500.01",
      },
    }),
    {
      code: "TRADING_CONSOLE_MERGE_MIN_PRICE_INVALID",
    },
  )
})

test("rejects an exact weighted replacement price above the current exchange maximum", () => {
  assert.throws(
    () => calculateMergedLimitOrder({
      orders,
      marketRules: {
        ...marketRules,
        maxPrice: "65499.99",
      },
    }),
    {
      code: "TRADING_CONSOLE_MERGE_MAX_PRICE_INVALID",
    },
  )
})

test("accepts a weighted replacement price inside current exchange bounds", () => {
  const result = calculateMergedLimitOrder({
    orders,
    marketRules: {
      ...marketRules,
      minPrice: "65000",
      maxPrice: "66000",
    },
  })

  assert.equal(result.price, "65500")
  assert.equal(result.quantity, "0.002")
})
