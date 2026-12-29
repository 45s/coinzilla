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

import { createGridMarketManager } from "./create-market-manager.js"

test("submits the previous empty BUY level on an exact price transition", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = 12
  const submitted = []
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
    },
    processPendingFilledOrders: async () => {},
  })

  await manager.observePrice({
    currentPrice: 13,
  })

  assert.deepEqual(submitted, [
    {
      side: "BUY",
      price: 11,
    },
  ])
})
