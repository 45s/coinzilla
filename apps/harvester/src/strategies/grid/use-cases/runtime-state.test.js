import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import {
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { createGridRuntimeState, restoreGridRuntimeOrders } from "./runtime-state.js"

function createState() {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.001,
    pricePrecision: 4,
    quantityPrecision: 2,
    settingsId: "grid-state-test",
  })
  return createGridRuntimeState({
    settings,
    submitLimitOrder: async () => ({ id: "order-1" }),
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
  })
}

test("creates isolated runtime state and restores broker-owned orders to their configured levels", () => {
  const context = createState()
  const result = restoreGridRuntimeOrders({
    context,
    orders: [{
      brokerOrderId: "buy-11",
      side: "BUY",
      price: "11",
      quantity: "1",
      type: "LIMIT",
    }],
  })

  assert.equal(result.restoredOrders, 1)
  assert.equal(context.levelsInfo.get("11").orders[0].id, "buy-11")
  assert.equal(context.levelsInfo.get("11").orders[0].settingsId, "grid-state-test")
})

test("fails closed when a restored order has no matching level or broker identity", () => {
  const context = createState()
  assert.throws(() => restoreGridRuntimeOrders({
    context,
    orders: [{
      brokerOrderId: "buy-outside",
      side: "BUY",
      price: "99",
      quantity: "1",
    }],
  }), (error) => error instanceof GridRuntimeError
    && error.code === GRID_RUNTIME_ERROR_CODES.RESTORED_ORDER_MISMATCH)
  const unresolvedContext = createState()
  const unresolved = restoreGridRuntimeOrders({
    context: unresolvedContext,
    orders: [{
      id: "unowned",
      side: "BUY",
      price: "11",
      quantity: "1",
    }],
  })
  assert.equal(unresolved.restoredOrders, 1)
  assert.equal(unresolvedContext.submissionUnresolved, true)
})

test("restores an upper-boundary SELL into the top configured Grid level", () => {
  const context = createState()
  const result = restoreGridRuntimeOrders({
    context,
    orders: [{
      brokerOrderId: "sell-at-upper-boundary",
      side: "SELL",
      price: "14",
      quantity: "1",
      type: "LIMIT",
    }],
  })

  assert.equal(result.restoredOrders, 1,
    "The restored upper-boundary SELL must be accepted as a Grid-owned order.")
  assert.equal(context.levelsInfo.get("13").orders[0].id, "sell-at-upper-boundary",
    "The maxRangePrice SELL must be tracked by the top level that owns its sellPrice.")
})


test("runtime state defaults provide a usable clock, wait, and no-op logger", async () => {
  const context = createState()
  assert.equal(Number.isFinite(context.now()), true)
  await context.wait(0)
  context.logger.info("test")
  context.logger.warn("test")
  context.logger.error("test")
})

test("restoring the same broker order more than once is idempotent", () => {
  const context = createState()
  const order = {
    brokerOrderId: "duplicate-order",
    clientOrderId: "duplicate-client",
    side: "BUY",
    price: "11",
    quantity: "1",
  }
  restoreGridRuntimeOrders({
    context,
    orders: [order, { ...order }],
  })
  assert.equal(context.levelsInfo.get("11").orders.length, 1)
})

test("runtime state requires all ownership-aware ports and rejects malformed restored orders", () => {
  const context = createState()
  const { settings } = context
  assert.throws(
    () => createGridRuntimeState({ settings }),
    /ownership-aware submitLimitOrder port/,
  )
  assert.throws(
    () => restoreGridRuntimeOrders({
      context,
      orders: [{
        brokerOrderId: "bad-side",
        side: "HOLD",
        price: "11",
        quantity: "1",
      }],
    }),
    /does not match the configured grid levels or identity/,
  )
  assert.throws(
    () => restoreGridRuntimeOrders({
      context,
      orders: [{
        brokerOrderId: "bad-quantity",
        side: "BUY",
        price: "11",
        quantity: "0",
      }],
    }),
    /does not match the configured grid levels or identity/,
  )
})
