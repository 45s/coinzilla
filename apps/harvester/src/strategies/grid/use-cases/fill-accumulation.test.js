import test from "node:test"
import assert from "node:assert/strict"
import { accumulateFill } from "./fill-accumulation.js"

function createContext() {
  return {
    seenFillIds: new Map(),
    accumulatedFills: new Map(),
    pendingFillIdsByOrder: new Map(),
    pendingFillReconciliation: new Set(),
    logger: {
      debug: () => {},
    },
  }
}

function createFill(overrides = {}) {
  return {
    id: "fill-1",
    quantity: {
      amount: "2",
    },
    quoteQuantity: {
      amount: "20",
    },
    commissionStatus: "COMPLETE",
    commissions: [],
    market: {
      baseAsset: {
        id: "BASE",
      },
      quoteAsset: {
        id: "QUOTE",
      },
    },
    ...overrides,
  }
}

test("accumulates complete canonical fill evidence exactly once", () => {
  const context = createContext()
  accumulateFill({
    context,
    orderId: "order-1",
    fill: createFill(),
  })
  accumulateFill({
    context,
    orderId: "order-1",
    fill: createFill(),
  })

  assert.deepEqual(context.accumulatedFills.get("order-1"), {
    quantity: "2",
    quoteQuantity: "20",
    commission: "0",
    quoteCommission: "0",
  })
  assert.equal(context.seenFillIds.get("order-1").has("fill-1"), true)
})

test("defers incomplete commission evidence and records its canonical fill identity", () => {
  const context = createContext()
  accumulateFill({
    context,
    orderId: "order-2",
    fill: createFill({
      id: "fill-pending",
      commissionStatus: "PENDING",
    }),
  })

  assert.equal(context.pendingFillReconciliation.has("order-2"), true)
  assert.equal(context.pendingFillIdsByOrder.get("order-2").has("fill-pending"), true)
  assert.equal(context.accumulatedFills.has("order-2"), false)
})

test("ignores fills without canonical identity", () => {
  const context = createContext()
  accumulateFill({
    context,
    orderId: "order-3",
    fill: { quantity: "1" },
  })
  assert.equal(context.accumulatedFills.size, 0)
  assert.equal(context.seenFillIds.size, 0)
})
