import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  calculateLegacyPositionReducerPendingBuyCommitment,
  calculateRemainingLegacyPositionReducerSellReservationQuantity,
  normalizeReservedLegacyPositionReducerSellPlan,
  sumLegacyPositionReducerCanonicalFillQuantities,
} from "./order-commitments.js"

function createOrder({
  originalQuantity = "10",
  executedQuantity = "0",
} = {}) {
  return {
    clientOrderId: "lpr-sell-1",
    originalQuantity: { amount: originalQuantity },
    executedQuantity: { amount: executedQuantity },
  }
}

test("normalizes a SELL reservation only when its split matches the canonical order quantity", () => {
  const normalized = normalizeReservedLegacyPositionReducerSellPlan({
    order: createOrder(),
    sellPlan: {
      quantity: "10",
      recoverySellQuantity: "6",
      legacySellQuantity: "4",
      minProfit: "1",
    },
  })

  assert.deepEqual(normalized, {
    quantity: "10",
    recoverySellQuantity: "6",
    legacySellQuantity: "4",
    minProfit: "1",
  })
  assert.equal(Object.isFrozen(normalized), true)
  assert.equal(normalizeReservedLegacyPositionReducerSellPlan({
    order: createOrder(),
    sellPlan: undefined,
  }), undefined)
})

test("rejects malformed or financially inconsistent SELL reservation plans", () => {
  assert.throws(
    () => normalizeReservedLegacyPositionReducerSellPlan({
      order: createOrder(),
      sellPlan: [],
    }),
    /requires an immutable allocation plan/,
  )
  assert.throws(
    () => normalizeReservedLegacyPositionReducerSellPlan({
      order: createOrder(),
      sellPlan: {
        cycleId: "cycle-1",
        quantity: "9",
        recoverySellQuantity: "6",
        legacySellQuantity: "4",
        minProfit: "1",
      },
    }),
    /does not match the reserved order quantity/,
  )
  assert.throws(
    () => normalizeReservedLegacyPositionReducerSellPlan({
      order: createOrder(),
      sellPlan: {
        cycleId: "cycle-1",
        quantity: "10",
        recoverySellQuantity: "0",
        legacySellQuantity: "10",
        minProfit: "1",
      },
    }),
    /does not match the reserved order quantity/,
  )
})

test("sums canonical fill quantities using exact decimal arithmetic", () => {
  assert.equal(sumLegacyPositionReducerCanonicalFillQuantities({
    canonicalFills: [
      { quantity: { amount: "0.1" } },
      { quantity: { amount: "0.2" } },
    ],
  }), "0.3")
})

function createPendingBuyCommitmentOrders() {
  return [
    {
      side: "BUY",
      type: "LIMIT",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        cycleId: "cycle-1",
      },
      originalQuantity: { amount: "3" },
      executedQuantity: { amount: "1" },
      limitPrice: { amount: "5" },
    },
    {
      side: "BUY",
      type: "LIMIT_MAKER",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        cycleId: "cycle-1",
      },
      originalQuantity: { amount: "2" },
      executedQuantity: { amount: "1" },
      limitPrice: { amount: "10" },
    },
    {
      side: "BUY",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        cycleId: "cycle-2",
      },
      originalQuantity: { amount: "10" },
      executedQuantity: { amount: "0" },
      limitPrice: { amount: "2" },
    },
    {
      side: "SELL",
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        cycleId: "cycle-1",
      },
      originalQuantity: { amount: "10" },
      executedQuantity: { amount: "0" },
      limitPrice: { amount: "100" },
    },
    {
      side: "BUY",
      ownership: {
        strategyId: StrategyId.COIN_GRABBER,
        cycleId: "cycle-1",
      },
      originalQuantity: { amount: "10" },
      executedQuantity: { amount: "0" },
      limitPrice: { amount: "100" },
    },
  ]
}

test("counts only remaining BUY commitments owned by the requested LPR cycle", () => {
  assert.equal(calculateLegacyPositionReducerPendingBuyCommitment({
    activeOrders: createPendingBuyCommitmentOrders(),
    cycleId: "cycle-1",
    pairConfig: {
      fees: {
        makerRate: "0.001",
        takerRate: "0.002",
      },
    },
  }), "20.03")
})

test("calculates remaining legacy SELL allocation proportionally to canonical execution", () => {
  assert.equal(calculateRemainingLegacyPositionReducerSellReservationQuantity({
    sellPlan: {
      quantity: "10",
      recoverySellQuantity: "6",
      legacySellQuantity: "4",
    },
    order: createOrder({ executedQuantity: "5" }),
    cycleId: "cycle-1",
    clientOrderId: "lpr-sell-1",
  }), "2")
})

test("rejects missing plans, over-execution and legacy allocation over-consumption", () => {
  assert.throws(
    () => calculateRemainingLegacyPositionReducerSellReservationQuantity({
      sellPlan: undefined,
      order: createOrder(),
      cycleId: "cycle-1",
      clientOrderId: "lpr-sell-1",
    }),
    /missing its durable allocation plan/,
  )
  assert.throws(
    () => calculateRemainingLegacyPositionReducerSellReservationQuantity({
      sellPlan: {
        quantity: "10",
        recoverySellQuantity: "6",
        legacySellQuantity: "4",
      },
      order: createOrder({ executedQuantity: "11" }),
      cycleId: "cycle-1",
      clientOrderId: "lpr-sell-1",
    }),
    /exceeds its reserved allocation quantity/,
  )
  assert.throws(
    () => calculateRemainingLegacyPositionReducerSellReservationQuantity({
      sellPlan: {
        quantity: "10",
        recoverySellQuantity: "0",
        legacySellQuantity: "4",
      },
      order: createOrder({ executedQuantity: "10" }),
      cycleId: "cycle-1",
      clientOrderId: "lpr-sell-1",
    }),
    /over-consumed its reserved legacy allocation/,
  )
})

test("rejects nonpositive profit and invalid SELL allocation splits", () => {
  const invalidPlans = [
    {
      minProfit: "0",
    },
    {
      recoverySellQuantity: "11",
      legacySellQuantity: "-1",
    },
    {
      recoverySellQuantity: "6",
      legacySellQuantity: "3",
    },
  ]

  for (const overrides of invalidPlans) {
    assert.throws(
      () => normalizeReservedLegacyPositionReducerSellPlan({
        order: createOrder(),
        sellPlan: {
          cycleId: "cycle-1",
          quantity: "10",
          recoverySellQuantity: "6",
          legacySellQuantity: "4",
          minProfit: "1",
          ...overrides,
        },
      }),
      /does not match the reserved order quantity/,
    )
  }
})
