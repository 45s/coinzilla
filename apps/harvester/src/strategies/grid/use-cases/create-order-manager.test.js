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

import { createGridOrderManager } from "./create-order-manager.js"

test("submits and records one owned Grid BUY per price level", async () => {
  const submitted = []
  const context = createContext({
    submitLimitOrder: async (order) => {
      submitted.push(order)
      return {
        ...order,
        id: "buy-11",
      }
    },
  })
  const manager = createGridOrderManager({ context })

  const first = await manager.placeOrder({
    side: "BUY",
    price: 11,
  })
  const duplicate = await manager.placeOrder({
    side: "BUY",
    price: 11,
  })

  assert.equal(first.id, "buy-11")
  assert.equal(duplicate.alreadyPresent, true)
  assert.equal(duplicate.order.id, "buy-11")
  assert.equal(submitted.length, 1)
  assert.deepEqual(
    context.levelsInfo.get(11).orders.map((item) => item.id),
    ["buy-11"],
  )
})
test("does not treat a client order id as a broker submission acknowledgement", async () => {
  const context = createContext({
    submitLimitOrder: async () => ({
      clientOrderId: "client-buy-11",
    }),
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
    side: "BUY",
    price: 11,
  })

  assert.equal(result, undefined)
  assert.equal(context.submissionUnresolved, true)
  assert.deepEqual(context.unresolvedSubmissionOrder, {
    side: "BUY",
    price: 11,
    clientOrderId: "client-buy-11",
  })
})

