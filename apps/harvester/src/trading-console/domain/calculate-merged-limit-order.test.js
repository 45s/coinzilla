import assert from "node:assert/strict"
import test from "node:test"
import { calculateMergedLimitOrder } from "./calculate-merged-limit-order.js"

const marketRules = {
  tickSize: "0.01",
  stepSize: "0.1",
  minQuantity: "0.1",
  minNotional: "5",
}

function order(overrides = {}) {
  return {
    brokerOrderId: "1001",
    symbol: "ADAUSDT",
    side: "SELL",
    type: "LIMIT",
    status: "OPEN",
    originalQuantity: "10",
    executedQuantity: "0",
    remainingQuantity: "10",
    limitPrice: "1",
    ...overrides,
  }
}

test("calculates a quantity-weighted limit price and combines remaining quantities exactly", () => {
  const result = calculateMergedLimitOrder({
    orders: [
      order({ brokerOrderId: "1001", limitPrice: "1" }),
      order({ brokerOrderId: "1002", limitPrice: "2" }),
      order({ brokerOrderId: "1003", limitPrice: "3" }),
    ],
    marketRules,
  })

  assert.deepEqual(result, {
    symbol: "ADAUSDT",
    side: "SELL",
    type: "LIMIT",
    quantity: "30",
    price: "2",
    quoteNotional: "60",
    sourceOrderIds: ["1001", "1002", "1003"],
  }, "Three equal remaining quantities must merge at their exact weighted-average price.")
})

test("uses only remaining quantity for partially filled source orders", () => {
  const result = calculateMergedLimitOrder({
    orders: [
      order({
        brokerOrderId: "1001",
        originalQuantity: "10",
        executedQuantity: "4",
        remainingQuantity: "6",
        limitPrice: "1",
      }),
      order({
        brokerOrderId: "1002",
        originalQuantity: "10",
        executedQuantity: "2",
        remainingQuantity: "8",
        limitPrice: "2",
      }),
    ],
    marketRules,
  })

  assert.equal(result.quantity, "14", "Only unfilled quantity may be transferred to the replacement.")
  assert.equal(result.price, "1.571428571428571428", "The replacement price must be quantity-weighted using exact remaining quantities.")
  assert.equal(result.quoteNotional, "22", "The replacement must preserve the combined remaining limit notional.")
})

test("rejects a weighted average that cannot be represented on the exchange tick size", () => {
  assert.throws(() => calculateMergedLimitOrder({
    orders: [
      order({ brokerOrderId: "1001", remainingQuantity: "1", originalQuantity: "1", limitPrice: "1" }),
      order({ brokerOrderId: "1002", remainingQuantity: "1", originalQuantity: "1", limitPrice: "1.005" }),
    ],
    marketRules,
  }), { code: "TRADING_CONSOLE_MERGE_PRICE_INCREMENT_INVALID" },
  "The use case must not silently round a price and change aggregate notional.")
})

test("rejects incompatible source orders and duplicate exchange identities", () => {
  assert.throws(() => calculateMergedLimitOrder({
    orders: [order(), order({ brokerOrderId: "1002", side: "BUY" })],
    marketRules,
  }), { code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID" },
  "BUY and SELL orders must never be combined.")

  assert.throws(() => calculateMergedLimitOrder({
    orders: [order(), order()],
    marketRules,
  }), { code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID" },
  "The same exchange order must not be counted twice.")
})

test("rejects terminal, non-limit, inconsistent and filter-invalid orders", () => {
  const invalidCases = [
    {
      orders: [order({ status: "FILLED" }), order({ brokerOrderId: "1002" })],
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Terminal orders cannot be merged.",
    },
    {
      orders: [order({ type: "MARKET" }), order({ brokerOrderId: "1002" })],
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Only LIMIT orders can be merged.",
    },
    {
      orders: [order({ originalQuantity: "10", executedQuantity: "2", remainingQuantity: "9" }), order({ brokerOrderId: "1002" })],
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Remaining quantity must agree with original minus executed quantity.",
    },
    {
      orders: [order({ remainingQuantity: "10.05", originalQuantity: "10.05" }), order({ brokerOrderId: "1002" })],
      code: "TRADING_CONSOLE_MERGE_QUANTITY_INCREMENT_INVALID",
      message: "The combined quantity must satisfy the exchange quantity increment.",
    },
  ]

  for (const scenario of invalidCases) {
    assert.throws(() => calculateMergedLimitOrder({
      orders: scenario.orders,
      marketRules,
    }), { code: scenario.code }, scenario.message)
  }
})

test("rejects a combined order below the exchange minimum notional", () => {
  assert.throws(() => calculateMergedLimitOrder({
    orders: [
      order({ brokerOrderId: "1001", originalQuantity: "1", remainingQuantity: "1", limitPrice: "1" }),
      order({ brokerOrderId: "1002", originalQuantity: "1", remainingQuantity: "1", limitPrice: "2" }),
    ],
    marketRules,
  }), { code: "TRADING_CONSOLE_MERGE_MIN_NOTIONAL_INVALID" },
  "The replacement must satisfy the exchange minimum notional.")
})
