import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import { createGridRuntimeState } from "./runtime-state.js"

function createContext(overrides = {}) {
  const settings = createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.001,
    precision: 4,
    quantityPrecision: 2,
    settingsId: "grid-manager-test",
  })
  return createGridRuntimeState({
    settings,
    submitLimitOrder: async (order) => ({
      ...order,
      id: "order-1",
    }),
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    ...overrides,
  })
}

import { createGridFillManager } from "./create-fill-manager.js"

test("applies a canonical owned fill and submits its paired Grid order", async () => {
  const context = createContext()
  context.levelsInfo.get(11).orders.push({
    id: "buy-1",
    side: "BUY",
    price: 11,
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return {
        id: "sell-1",
      }
    },
  })

  const result = await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: "buy-1",
      executedQuantity: {
        amount: "1",
      },
    },
    fill: {
      id: "fill-1",
      market: {
        baseAsset: {
          id: "BASE",
        },
      },
      quantity: {
        amount: "1",
      },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })

  assert.equal(result.matched, true)
  assert.deepEqual(submitted, [
    {
      side: "SELL",
      price: 12,
      quantity: 1,
    },
  ])
  assert.deepEqual(context.levelsInfo.get(11).orders, [])
})


test("retains an owned filled order when paired replacement submission is rejected", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-rejected-replacement",
    side: "BUY",
    price: 11,
  }
  context.levelsInfo.get(11).orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => ({
      rejected: true,
      reason: "operator-gate-closed",
    }),
  })
  const result = await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-rejected-replacement",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(result.matched, true)
  assert.equal(result.deferred, true)
  assert.equal(context.levelsInfo.get(11).orders[0], ownedOrder)
})
