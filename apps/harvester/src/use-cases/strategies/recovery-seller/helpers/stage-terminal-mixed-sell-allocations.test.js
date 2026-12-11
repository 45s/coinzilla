import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../domain/strategies/strategy-ids.js"
import { createOrderOwnership } from "../../../../domain/orders/order-ownership.js"
import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { createMixedSellFillReconciliation } from "../../../../domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import {
  createLegacyPositionReducerTerminalMixedSellFillAllocation,
  stageLegacyPositionReducerTerminalMixedSellAllocations,
} from "./stage-terminal-mixed-sell-allocations.js"

const baseAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

function createFill({ tradeId, quantity, quoteQuantity }) {
  return new Fill({
    tradeId,
    brokerOrderId: "broker-lpr-sell",
    clientOrderId: "lpr-sell-1",
    market,
    side: "SELL",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createOrder({ executedQuantity = "5" } = {}) {
  return new CanonicalOrder({
    clientOrderId: "lpr-sell-1",
    brokerOrderId: "broker-lpr-sell",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status: "PARTIALLY_FILLED",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
  })
}

function createOrderRegistry(order) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr:market:BTCUSDT",
      purpose: "RECOVERY_SELL",
      cycleId: "cycle-1",
    },
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return new OrderRegistry({
    orders: [order],
    ownerships: [ownership],
  })
}

test("allocates each canonical terminal SELL fill by cumulative recovery target", () => {
  const order = createOrder()
  const orderRegistry = createOrderRegistry(order)
  const firstFill = createFill({
    tradeId: "lpr-sell-fill-1",
    quantity: "3",
    quoteQuantity: "6",
  })
  const secondFill = createFill({
    tradeId: "lpr-sell-fill-2",
    quantity: "2",
    quoteQuantity: "4",
  })
  const reconciliation = createMixedSellFillReconciliation({
    order,
    orderRegistry,
  })

  const staged = stageLegacyPositionReducerTerminalMixedSellAllocations({
    orderRegistry,
    order,
    canonicalFills: [firstFill, secondFill],
    sellPlan: {
      quantity: "10",
      recoverySellQuantity: "6",
      legacySellQuantity: "4",
    },
    reconciliation,
  })

  assert.equal(
    staged.canonicalFillAllocations[0].recovery.grossBaseQuantity,
    "1.8",
  )
  assert.equal(
    staged.canonicalFillAllocations[0].legacy.grossBaseQuantity,
    "1.2",
  )
  assert.equal(
    staged.canonicalFillAllocations[1].recovery.grossBaseQuantity,
    "1.2",
  )
  assert.equal(
    staged.canonicalFillAllocations[1].legacy.grossBaseQuantity,
    "0.8",
  )
  assert.equal(staged.reconciliation.stagedQuantity, "5")
  assert.equal(staged.reconciliation.stagedRecoveryQuantity, "3")
  assert.equal(staged.reconciliation.stagedLegacyQuantity, "2")
})

test("builds one immutable per-fill allocation from the cumulative recovery target", () => {
  const order = createOrder({
    executedQuantity: "3",
  })
  const orderRegistry = createOrderRegistry(order)
  const fill = createFill({
    tradeId: "lpr-sell-single-fill",
    quantity: "3",
    quoteQuantity: "6",
  })

  const staged = createLegacyPositionReducerTerminalMixedSellFillAllocation({
    orderRegistry,
    fill,
    sellPlan: {
      quantity: "10",
      recoverySellQuantity: "6",
      legacySellQuantity: "4",
    },
    cumulativeFillQuantity: "3",
    cumulativeRecoveryQuantity: "0",
  })

  assert.equal(staged.allocation.recovery.grossBaseQuantity, "1.8")
  assert.equal(staged.allocation.legacy.grossBaseQuantity, "1.2")
  assert.equal(staged.cumulativeRecoveryTarget, "1.8")
  assert.equal(Object.isFrozen(staged.allocation), true)
})

test("rejects terminal fill history that does not match the canonical executed quantity", () => {
  const order = createOrder({
    executedQuantity: "5",
  })
  const orderRegistry = createOrderRegistry(order)
  const reconciliation = createMixedSellFillReconciliation({
    order,
    orderRegistry,
  })

  assert.throws(
    () => stageLegacyPositionReducerTerminalMixedSellAllocations({
      orderRegistry,
      order,
      canonicalFills: [
        createFill({
          tradeId: "lpr-sell-incomplete-fill",
          quantity: "4",
          quoteQuantity: "8",
        }),
      ],
      sellPlan: {
        quantity: "10",
        recoverySellQuantity: "6",
        legacySellQuantity: "4",
      },
      reconciliation,
    }),
    /differs from the canonical terminal order/,
  )
})
