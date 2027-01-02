import test from "node:test"
import assert from "node:assert/strict"
import {
  clearFillState,
  findOwnedFilledOrderOrClearState,
  findOwnedLevel,
} from "./fill-replacement-workflow.js"

function createContext() {
  return {
    levelsInfo: new Map([
      ["10", {
        orders: [{
          id: "order-1",
          clientOrderId: "client-1",
        }],
      }],
      ["11", {
        orders: [{
          id: "order-2",
          clientOrderId: "client-2",
        }],
      }],
    ]),
    pendingFilledOrders: new Map([
      ["order-1", {}],
    ]),
    pendingFillReconciliation: new Set(["order-1"]),
    pendingFillIdsByOrder: new Map([
      ["order-1", new Set(["fill-1"])],
    ]),
    accumulatedFills: new Map([
      ["order-1", { quantity: "1" }],
    ]),
    seenFillIds: new Map([
      ["order-1", new Set(["fill-1"])],
    ]),
  }
}

test("finds an owned level by broker order ID or client order ID", () => {
  const context = createContext()
  assert.equal(findOwnedLevel({
    context,
    orderKey: "order-1",
  }), context.levelsInfo.get("10"))
  assert.equal(findOwnedLevel({
    context,
    orderKey: "unknown",
    clientOrderId: "client-2",
  }), context.levelsInfo.get("11"))
})

test("returns owned order state when the filled order is still registered", () => {
  const context = createContext()
  const state = findOwnedFilledOrderOrClearState({
    context,
    orderKey: "order-1",
    clientOrderId: "client-1",
  })
  assert.equal(state.ownedLevel, context.levelsInfo.get("10"))
  assert.equal(state.ownedOrder.id, "order-1")
})

test("clears all fill reconciliation state when ownership cannot be proven", () => {
  const context = createContext()
  const state = findOwnedFilledOrderOrClearState({
    context,
    orderKey: "order-1",
    clientOrderId: "not-owned",
  })
  assert.equal(state, undefined)
  assert.equal(context.pendingFilledOrders.has("order-1"), false)
  assert.equal(context.pendingFillReconciliation.has("order-1"), false)
  assert.equal(context.pendingFillIdsByOrder.has("order-1"), false)
  assert.equal(context.accumulatedFills.has("order-1"), false)
  assert.equal(context.seenFillIds.has("order-1"), false)
})

test("clearFillState is idempotent for unknown orders", () => {
  const context = createContext()
  assert.doesNotThrow(() => clearFillState({
    context,
    orderKey: "missing",
  }))
})
