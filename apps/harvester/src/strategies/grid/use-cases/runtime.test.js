import test from "node:test"
import assert from "node:assert/strict"
import { multiplyDecimal } from "@coinzilla/utils"
import { createGridSettings } from "../domain/settings.js"
import { createGridRuntime } from "./runtime.js"


function createCanonicalGridFill({ id, quantity = "1", price = "11" }) {
  return {
    id,
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: quantity },
    quoteQuantity: {
      amount: multiplyDecimal({
        left: price,
        right: quantity,
      }),
    },
    commissions: [],
    commissionStatus: "COMPLETE",
  }
}

function createAggregatedGridFill({ id, quantity, commission }) {
  return {
    id,
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: String(quantity) },
    quoteQuantity: {
      amount: multiplyDecimal({
        left: "11",
        right: String(quantity),
      }),
    },
    price: { amount: "11" },
    commissions: [{
      amount: {
        asset: { id: "BASE" },
        amount: String(commission),
      },
    }],
    commissionStatus: "COMPLETE",
  }
}

function fixture({ submitLimitOrder, cancelOwnedOrders } = {}) {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    gridQuoteSizingAmount: "80",
    symbol: "TESTUSDT",
            pricePrecision: 4,
    quantityPrecision: 2,
    settingsId: "grid-test",
  })
  const submitted = []
  let nextId = 1
  const runtime = createGridRuntime({
    settings,
    now: () => 20_000,
    isTradingReady: () => true,
    submitLimitOrder: async (order) => {
      if (submitLimitOrder) {
        return submitLimitOrder({
          order,
          orders: submitted,
        })
      }
      const placed = {
        ...order,
        id: nextId++,
      }
      submitted.push(placed)
      return placed
    },
    cancelOwnedOrders: cancelOwnedOrders ?? (async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
      remainingFillReconciliation: [],
      unresolvedSubmission: false,
    })),
    logger: { info() {},
    warn() {},
    error() {} },
  })
  return { runtime,
  submitted,
  settings }
}

test("submits initial BUY levels below current price in descending order", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  assert.deepEqual(submitted.map(({ side,
  price }) => [side,
  price]),
  [["BUY",
  "11"],
  ["BUY",
  "10"]])
})

test("matches owned fills and submits the paired opposite order", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const result = await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: buy.id,
      price: "11",
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "grid-fill-1",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(result.matched,
  true)
  assert.deepEqual([submitted.at(-1).side,
  submitted.at(-1).price,
  submitted.at(-1).quantity],
  ["SELL",
  "12",
  "1"])
})

test("retains a filled Grid order and retries its paired replacement after deferred submission", async () => {
  let deferSell = true
  const { runtime, submitted } = fixture({
    submitLimitOrder: async ({ order, orders }) => {
      if (order.side === "SELL" && deferSell) {
        deferSell = false
        return { deferred: true }
      }
      const placed = {
        ...order,
        id: orders.length + 1,
      }
      orders.push(placed)
      return placed
    },
  })
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const result = await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: buy.id,
      price: "11",
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-1",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(result.deferred, true)
  assert.equal(runtime.getSnapshot().levels.get("11").orders.length, 1,
    "The filled order must remain tracked until its paired replacement is acknowledged.")
  await runtime.observePrice({ currentPrice: "13" })
  assert.deepEqual([submitted.at(-1).side, submitted.at(-1).price], ["SELL", "12"])
  assert.equal(runtime.getSnapshot().levels.get("11").orders.length, 0)
})

test("ignores fills not owned by this grid or belonging to another market", async () => {
  const { runtime } = fixture()
  assert.equal(await runtime.observeOrder({ executedOrder: { symbol: "OTHER",
  status: "FILLED",
  side: "BUY",
  orderId: 1,
  price: "11",
  quantity: "1" } }),
  undefined)
  assert.equal(await runtime.observeOrder({ executedOrder: { symbol: "TESTUSDT",
  status: "FILLED",
  side: "BUY",
  orderId: 999,
  price: "11",
  quantity: "1" } }),
  undefined)
})

test("stopped runtime rejects market activity", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.stop()
  await runtime.observePrice({ currentPrice: "12" })
  assert.equal(submitted.length,
  0)
  assert.equal(runtime.getSnapshot().stopped,
  true)
})

test("requires an ownership-aware submission port", () => {
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  assert.throws(() => createGridRuntime({ settings }),
  /ownership-aware submitLimitOrder/)
})


test("waits for user-data readiness warm-up before initial placement", async () => {
  let currentTime = 0
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  const submitted = []
  const runtime = createGridRuntime({
    settings,
    now: () => currentTime,
    isTradingReady: () => true,
    submitLimitOrder: async (order) => { const result = { ...order,
    id: submitted.length + 1 }; submitted.push(result); return result },
    cancelOwnedOrders: async () => ({ ok: true,
    reconciled: true,
    remainingOrders: [],
    unresolvedOrders: [] }),
    logger: { info() {},
    warn() {},
    error() {} },
  })
  await runtime.observePrice({ currentPrice: "12" })
  assert.equal(submitted.length,
  0)
  currentTime = 10_001
  await runtime.observePrice({ currentPrice: "13" })
  assert.deepEqual(submitted.map(({ side,
  price }) => [side,
  price]),
  [["BUY", "12"], ["BUY", "11"], ["BUY", "10"]])
})

test("price-level transition submits the previous level BUY only when it is empty", async () => {
  const { runtime, submitted, settings } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  settings.levelsInfo.get("11").orders = []
  await runtime.observePrice({ currentPrice: "13" })
  assert.deepEqual([submitted.at(-1).side, submitted.at(-1).price], ["BUY", "11"])
  await runtime.observePrice({ currentPrice: "13.5" })
  assert.equal(submitted.length, 3, "a non-grid tick does not submit another order")
})


test("stop cancels all tracked grid orders and clears only after confirmation", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  assert.equal(submitted.length,
  2)
  const result = await runtime.stop()
  assert.equal(result.canceledOrders,
  2)
  for (const level of runtime.getSnapshot().levels.values()) {
    assert.deepEqual(level.orders,
    [])
  }
})


test("unresolved submission outcome blocks shutdown until owned-order reconciliation proves terminality", async () => {
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  let reconciliationInput
  const runtime = createGridRuntime({
    settings,
    now: () => 20_000,
    isTradingReady: () => true,
    submitLimitOrder: async () => {
      const error = new Error("broker response lost")
      error.outcomeUnknown = true
      throw error
    },
    cancelOwnedOrders: async (input) => {
      reconciliationInput = input
      return {
        ok: true,
        reconciled: true,
        remainingOrders: [],
        unresolvedOrders: [],
        unresolvedSubmission: false,
      }
    },
    logger: { info() {},
    warn() {},
    error() {} },
  })
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  assert.equal(runtime.getSnapshot().submissionUnresolved,
  true)
  await runtime.stop()
  assert.equal(reconciliationInput.unresolvedSubmission,
  true)
  assert.equal(runtime.getSnapshot().submissionUnresolved,
  false)
})


test("aggregates unique partial fills and base commissions before paired replacement", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const partial = {
    symbol: "TESTUSDT",
    status: "PARTIALLY_FILLED",
    side: "BUY",
    orderId: buy.id,
    price: "11",
  }
  await runtime.observeOrder({
    executedOrder: partial,
    fill: createAggregatedGridFill({
      id: "trade-1",
      quantity: "0.4",
      commission: "0.004",
    }),
  })
  await runtime.observeOrder({
    executedOrder: partial,
    fill: createAggregatedGridFill({
      id: "trade-1",
      quantity: "0.4",
      commission: "0.004",
    }),
  })
  const result = await runtime.observeOrder({
    executedOrder: {
      ...partial,
      status: "FILLED",
    },
    fill: createAggregatedGridFill({
      id: "trade-2",
      quantity: "0.6",
      commission: "0.006",
    }),
  })
  assert.equal(result.matched,
  true)
  assert.deepEqual([submitted.at(-1).side,
  submitted.at(-1).price,
  submitted.at(-1).quantity],
  ["SELL",
  "12",
  "0.99"])
  assert.equal(runtime.getSnapshot().stats.executedOrders.buy,
  1)
})


test("runtime does not latch running before readiness and a market price are available", async () => {
  let currentTime = 20_000
  let ready = false
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  const submitted = []
  const runtime = createGridRuntime({
    settings,
    now: () => currentTime,
    isTradingReady: () => ready,
    submitLimitOrder: async (order) => { const result = { ...order,
    id: submitted.length + 1 }; submitted.push(result); return result },
    cancelOwnedOrders: async () => ({ ok: true,
    reconciled: true,
    remainingOrders: [],
    unresolvedOrders: [] }),
    logger: { info() {},
    warn() {},
    error() {} },
  })
  const deferred = await runtime.start()
  assert.equal(deferred.deferred,
  true)
  assert.equal(runtime.getSnapshot().running,
  false)
  ready = true
  await runtime.observePrice({ currentPrice: "12" })
  currentTime = 31_000
  await runtime.observePrice({ currentPrice: "13" })
  assert.deepEqual(submitted.map(({ side,
  price }) => [side,
  price]),
  [["BUY", "12"], ["BUY", "11"], ["BUY", "10"]])
})

test("incomplete base commission defers a filled order until reconciliation", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const result = await runtime.observeOrder({
    executedOrder: { symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: buy.id,
    quantity: "1" },
    fill: {
      id: "trade-pending",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "PENDING",
    },
  })
  assert.equal(result.deferred,
  true)
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount,
  1)
  assert.equal(submitted.length,
  2)
  await runtime.stop()
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount,
  0)
})

test("initial placement preserves Farmzilla's single wait before the 100th BUY", async () => {
  const settings = createGridSettings({
    minRangePrice: "1",
    maxRangePrice: "103",
    levels: 102,
    gridQuoteSizingAmount: "10300",
    symbol: "TESTUSDT",
            pricePrecision: 4,
    quantityPrecision: 2,
  })
  const submitted = []
  const waits = []
  const runtime = createGridRuntime({
    settings,
    now: () => 20_000,
    isTradingReady: () => true,
    wait: async (milliseconds) => { waits.push(milliseconds) },
    submitLimitOrder: async (order) => { const result = { ...order,
    id: submitted.length + 1 }; submitted.push(result); return result },
    cancelOwnedOrders: async () => ({ ok: true,
    reconciled: true,
    remainingOrders: [],
    unresolvedOrders: [] }),
    logger: { info() {},
    warn() {},
    error() {} },
  })
  await runtime.observePrice({ currentPrice: "103" })
  await runtime.start()
  assert.equal(submitted.length,
  102)
  assert.deepEqual(waits,
  [10_000])
})

test("runtime requires an authoritative readiness port", () => {
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  assert.throws(() => createGridRuntime({
    settings,
    submitLimitOrder: async () => ({ id: "order-1" }),
    cancelOwnedOrders: async () => ({ ok: true,
    reconciled: true,
    remainingOrders: [],
    unresolvedOrders: [] }),
  }),
  /authoritative isTradingReady port/)
})

test("fails closed during shutdown while canonical Grid fill evidence remains incomplete", async () => {
  const { runtime, submitted } = fixture({
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
      remainingFillReconciliation: ["buy-1"],
    }),
  })
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: buy.id,
      clientOrderId: buy.clientOrderId,
    },
  })
  await assert.rejects(runtime.stop(), /fill reconciliation/)
  assert.equal(runtime.getSnapshot().stopped, false,
    "A failed shutdown must not report the runtime as stopped.")
  assert.equal(runtime.getSnapshot().stopping, true,
    "A failed shutdown must keep the runtime closed to new trading activity.")
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount, 1)
})

test("runtime fails shutdown closed when cancellation cannot prove reconciliation", async () => {
  const settings = createGridSettings({ minRangePrice: "10",
  maxRangePrice: "14",
  levels: 4,
  gridQuoteSizingAmount: "80",
  symbol: "TESTUSDT",
      pricePrecision: 4,
  quantityPrecision: 2 })
  const runtime = createGridRuntime({
    settings,
    now: () => 20_000,
    isTradingReady: () => true,
    submitLimitOrder: async (order) => ({ ...order,
    id: "order-1" }),
    cancelOwnedOrders: async () => ({ ok: true,
    remainingOrders: [],
    unresolvedOrders: [] }),
    logger: { info() {},
    warn() {},
    error() {} },
  })
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  await assert.rejects(() => runtime.stop(),
  /terminal order state/)
  assert.equal(runtime.getSnapshot().levels.get("11").orders.length,
  1)
})

async function createPendingCommissionFixture() {
  const { runtime, submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const partial = {
    id: "trade-partial",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "0.4" },
      quoteQuantity: { amount: "4.4" },
    commissions: [],
    commissionStatus: "PENDING",
  }
  const finalFill = {
    id: "trade-final",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "0.6" },
      quoteQuantity: { amount: "6.6" },
    commissions: [{
      amount: {
        asset: { id: "BASE" },
        amount: "0.006",
      },
    }],
    commissionStatus: "COMPLETE",
  }
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: buy.id,
    executedQuantity: { amount: "1" },
    commission: "0",
  }
  await runtime.observeOrder({
    executedOrder: {
      ...executedOrder,
      status: "PARTIALLY_FILLED",
      executedQuantity: { amount: "0.4" },
    },
    fill: partial,
  })
  const deferred = await runtime.observeOrder({
    executedOrder,
    fill: finalFill,
  })
  return {
    runtime,
    submitted,
    buy,
    partial,
    executedOrder,
    deferred,
  }
}

test("commission-pending partial fills defer replacement until the missing fill is reconciled", async () => {
  const { runtime, submitted, deferred } = await createPendingCommissionFixture()
  assert.equal(deferred.deferred, true)
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount, 1)
  assert.equal(submitted.length, 2)
})

test("defers a terminal Grid fill until canonical quantity evidence is available", async () => {
  const { runtime, submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: buy.id,
    clientOrderId: buy.clientOrderId,
  }
  const deferred = await runtime.observeOrder({ executedOrder })
  assert.equal(deferred.deferred, true)
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount, 1)
  assert.equal(submitted.length, 2)

  const reconciled = await runtime.observeOrder({
    executedOrder: {
      ...executedOrder,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "grid-quantity-evidence",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(reconciled.matched, true)
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount, 0)
  assert.equal(submitted.at(-1).side, "SELL")
})

test("replayed canonical commission evidence completes a pending Grid replacement", async () => {
  const {
    runtime,
    submitted,
    partial,
    executedOrder,
  } = await createPendingCommissionFixture()
  const reconciled = await runtime.observeOrder({
    executedOrder,
    fill: {
      ...partial,
      commissionStatus: "COMPLETE",
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "0.004",
        },
      }],
    },
  })
  assert.equal(reconciled.matched, true)
  assert.deepEqual([
    submitted.at(-1).side,
    submitted.at(-1).price,
    submitted.at(-1).quantity,
  ], ["SELL", "12", "0.99"])
  assert.equal(runtime.getSnapshot().fillReconciliationPendingCount, 0)
})

test("restores broker-owned orders into their exact Grid price levels", () => {
  const { runtime } = fixture()
  const result = runtime.restoreOwnedOrders([{
    brokerOrderId: "broker-order-1",
    clientOrderId: "client-order-1",
    status: "NEW",
    side: "BUY",
    price: { amount: "11" },
    quantity: { amount: "2" },
  }])
  assert.equal(result.restoredOrders, 1)
  assert.equal(runtime.getSnapshot().levels.get("11").orders[0].id, "broker-order-1")
  assert.equal(runtime.getSnapshot().levels.get("11").orders[0].clientOrderId, "client-order-1")
})

test("keeps Grid blocked when a restored submission has no broker identity", () => {
  const { runtime } = fixture()
  runtime.restoreOwnedOrders([{
    clientOrderId: "client-order-unknown",
    status: "PENDING",
    side: "BUY",
    price: "11",
    quantity: "2",
  }])
  assert.equal(runtime.getSnapshot().submissionUnresolved, true)
})

test("fails closed when restored Grid order price is outside configured levels", () => {
  const { runtime } = fixture()
  assert.throws(() => runtime.restoreOwnedOrders([{
    brokerOrderId: "broker-order-invalid",
    side: "BUY",
    price: "99",
    quantity: "2",
  }]), /configured grid levels/)
})

test("does not submit a new BUY below a level that already has an active SELL", async () => {
  const { runtime,
  submitted } = fixture()
  await runtime.observePrice({ currentPrice: "12" })
  await runtime.start()
  const [buy] = submitted
  await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: buy.id,
      price: "11",
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "grid-fill-2",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(submitted.at(-1).side,
  "SELL")
  assert.equal(submitted.at(-1).price,
  "12")
  await runtime.observePrice({ currentPrice: "13" })
  assert.equal(submitted.length,
  3)
})

test("tracks the upper-boundary paired SELL and returns to the preceding BUY level", async () => {
  const { runtime, submitted } = fixture()
  await runtime.observePrice({ currentPrice: "14" })
  await runtime.start()
  const topBuy = submitted.find((order) => order.side === "BUY" && order.price === "13")

  const buyResult = await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: topBuy.id,
      price: "13",
      executedQuantity: { amount: "1" },
    },
    fill: createCanonicalGridFill({
      id: "grid-upper-buy-fill",
      price: "13",
    }),
  })

  assert.equal(buyResult.matched, true,
    "The top-level BUY fill must be matched to its Grid-owned level.")
  const topSell = submitted.at(-1)
  assert.deepEqual([topSell.side, topSell.price], ["SELL", "14"],
    "The top BUY level must place its paired SELL at maxRangePrice.")
  assert.equal(runtime.getSnapshot().levels.get("13").orders.length, 1,
    "The upper-boundary SELL must remain tracked on its owning top level.")

  const sellResult = await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "SELL",
      orderId: topSell.id,
      price: "14",
      executedQuantity: { amount: "1" },
    },
    fill: createCanonicalGridFill({
      id: "grid-upper-sell-fill",
      price: "14",
    }),
  })

  assert.equal(sellResult.matched, true,
    "The upper-boundary SELL fill must use its owning level for replacement calculation.")
  assert.equal(sellResult.deferred, undefined,
    "An existing BUY at the target level satisfies the paired replacement.")
  assert.deepEqual(
    [sellResult.replacement.side, sellResult.replacement.price],
    ["BUY", "13"],
    "The upper-boundary SELL must return to the highest configured BUY level.")
  assert.deepEqual(
    runtime.getSnapshot().levels.get("13").orders.map((order) => [order.side, order.price]),
    [["BUY", "13"]],
    "The new top-level BUY must remain tracked after the upper-boundary SELL fills.")
  assert.deepEqual(runtime.getSnapshot().pendingFilledOrderIds, [])
})

test("completes a bottom-boundary SELL without submitting a BUY below the grid", async () => {
  const { runtime, submitted } = fixture()
  runtime.restoreOwnedOrders([{
    brokerOrderId: "grid-bottom-sell",
    side: "SELL",
    price: "10",
    quantity: "1",
    type: "LIMIT",
  }])

  const result = await runtime.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "SELL",
      orderId: "grid-bottom-sell",
      price: "10",
      executedQuantity: { amount: "1" },
    },
    fill: createCanonicalGridFill({
      id: "grid-bottom-sell-fill",
      price: "10",
    }),
  })

  assert.equal(result.matched, true)
  assert.equal(result.boundary, true,
    "The -1 Farmzilla boundary means no replacement BUY is placed.")
  assert.equal(submitted.length, 0,
    "Grid must not submit an order below minRangePrice.")
  assert.equal(runtime.getSnapshot().levels.get("10").orders.length, 0)
  assert.deepEqual(runtime.getSnapshot().pendingFilledOrderIds, [])
})
