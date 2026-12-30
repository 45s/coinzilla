import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import {
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "../domain/calculation-error.js"
import { createGridRuntimeState } from "./runtime-state.js"

function createContext(overrides = {}) {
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
  context.levelsInfo.get("11").orders.push({
    id: "buy-1",
    side: "BUY",
    price: "11",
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
      price: "12",
      quantity: "1",
    },
  ])
  assert.deepEqual(context.levelsInfo.get("11").orders, [])
})


test("retains an owned filled order when paired replacement submission is rejected", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-rejected-replacement",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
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
  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder)
})

test("waits for complete commission evidence before replacing an owned filled order", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-pending-commission",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "sell-after-commission" }
    },
  })
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: ownedOrder.id,
    executedQuantity: { amount: "1" },
  }
  const pendingFill = {
    id: "fill-awaiting-commission",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "1" },
    commissions: [],
    commissionStatus: "PENDING",
  }

  const deferred = await manager.observeOrder({
    executedOrder,
    fill: pendingFill,
  })
  assert.equal(deferred.deferred, true)
  assert.equal(submitted.length, 0)
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), true)

  const completed = await manager.observeOrder({
    executedOrder,
    fill: {
      ...pendingFill,
      commissionStatus: "COMPLETE",
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "0.01",
        },
      }],
    },
  })
  assert.equal(completed.matched, true)
  assert.deepEqual(submitted, [{
    side: "SELL",
    price: "12",
    quantity: "0.99",
  }])
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), false)
})

test("ignores non-owned, stopped, mismatched-symbol and incomplete execution events", async () => {
  const context = createContext()
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      throw new Error("No order should be submitted")
    },
  })
  const baseOrder = {
    symbol: "TESTUSDT",
    status: "PARTIALLY_FILLED",
    side: "BUY",
    orderId: "unowned-order",
    executedQuantity: { amount: "1" },
  }

  assert.equal(await manager.observeOrder({
    executedOrder: baseOrder,
    fill: null,
  }), undefined)
  assert.equal(await manager.observeOrder({
    executedOrder: {
      ...baseOrder,
      symbol: "OTHERUSDT",
    },
    fill: null,
  }), undefined)
  assert.equal(await manager.observeOrder({
    executedOrder: {
      ...baseOrder,
      orderId: undefined,
      id: undefined,
      brokerOrderId: undefined,
      clientOrderId: undefined,
    },
    fill: null,
  }), undefined)
  context.stopped = true
  assert.equal(await manager.observeOrder({
    executedOrder: baseOrder,
    fill: null,
  }), undefined)
})


test("does not submit duplicate paired orders when the same canonical fill is delivered concurrently", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-concurrent-fill",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  let releaseSubmission
  const submissionGate = new Promise((resolve) => {
    releaseSubmission = resolve
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      await submissionGate
      return { id: "sell-concurrent-fill" }
    },
  })
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: ownedOrder.id,
    executedQuantity: { amount: "1" },
  }
  const fill = {
    id: "same-canonical-fill",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "1" },
    commissions: [],
    commissionStatus: "COMPLETE",
  }

  const firstObservation = manager.observeOrder({
    executedOrder,
    fill,
  })
  const secondObservation = manager.observeOrder({
    executedOrder,
    fill,
  })
  await Promise.resolve()
  const submissionsWhileFirstWasPending = submitted.length
  releaseSubmission()
  const [firstResult, secondResult] = await Promise.all([
    firstObservation,
    secondObservation,
  ])

  assert.equal(submissionsWhileFirstWasPending, 1,
    "A duplicate canonical fill must not submit a second paired order while the first acknowledgement is pending.")
  assert.equal(firstResult.matched, true,
    "The first owned fill must complete after its paired order is acknowledged.")
  assert.equal(secondResult.deferred, true,
    "A concurrent duplicate fill must be deferred behind the in-flight paired-order submission.")
  assert.deepEqual(context.levelsInfo.get("11").orders, [],
    "The filled source order must be retired only after one paired replacement is acknowledged.")
})

test("rejects malformed base-asset commission evidence with a typed Grid error", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-invalid-commission",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => undefined,
  })

  await assert.rejects(manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-invalid-commission",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "not-a-number",
        },
      }],
      commissionStatus: "COMPLETE",
    },
  }), (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION)
})

test("rejects malformed canonical fill quantity with a typed Grid error", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-invalid-quantity",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => undefined,
  })

  await assert.rejects(manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-invalid-quantity",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "not-a-number" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  }), (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY)
})
