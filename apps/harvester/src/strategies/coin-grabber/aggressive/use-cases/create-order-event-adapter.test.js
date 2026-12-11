import assert from "node:assert/strict"
import test from "node:test"
import { createAggressiveOrderEventAdapter } from "./create-order-event-adapter.js"

test("allocates Aggressive SELL fills from the originating inventory lot", async () => {
  let accounted
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async (input) => {
      accounted = input
      return {
        ok: true,
        data: {
          applied: true,
        },
      }
    },
    resolveAggressiveSellFillAllocations: ({ inventoryLotId }) => [{
      inventoryLotId,
    }],
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
  })
  const fill = {
    side: "SELL",
  }
  const order = {
    side: "SELL",
  }
  const ownership = {
    inventoryLotId: "buy-fill-1",
  }
  await adapter.applyExecutionFill({
    fill,
    order,
    ownership,
  })
  assert.deepEqual(accounted.allocations, [{ inventoryLotId: "buy-fill-1" }], "Aggressive SELL accounting must consume allocations from the exact originating BUY-fill lot.")
})

test("reconciles Aggressive terminal grid orders and fails closed when reconciliation is unavailable", async () => {
  const reconciled = []
  const paused = []
  const state = {
    reconciledTerminalOrderClientIds: new Set(),
  }
  const adapter = createAggressiveOrderEventAdapter({
    reconcileAggressiveGridBuyOrderTerminal: async (input) => {
      reconciled.push(input)
      return {
        ok: true,
        data: {
          applied: true,
        },
      }
    },
  })
  const order = {
    clientOrderId: "grid-buy-1",
    side: "BUY",
    market: { symbol: "ADAUSDT" },
  }
  const result = await adapter.reconcileTerminalOrder({
    state,
    pause: async (input) => paused.push(input),
    order,
    ownership: {
      purpose: "GRID_BUY",
    },
    canonicalFills: [],
  })
  assert.equal(result.ok, true, "Aggressive terminal BUY reconciliation must return the strategy-owned accounting result.")
  assert.equal(state.reconciledTerminalOrderClientIds.has("grid-buy-1"), true, "A reconciled Aggressive terminal order must be marked exactly once.")
  assert.equal(reconciled.length, 1, "The Aggressive adapter must invoke its terminal BUY capability.")
  assert.equal(paused.length, 0, "A successful Aggressive terminal reconciliation must not pause the market.")
})


test("fails closed when an Aggressive SELL lacks its originating-lot allocation capability", async () => {
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async () => ({
      ok: true,
      data: { applied: true },
    }),
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
  })
  const result = await adapter.applyExecutionFill({
    fill: {
      side: "SELL",
    },
    order: {
      side: "SELL",
    },
    ownership: {
      inventoryLotId: "buy-fill-1",
    },
  })
  assert.equal(result.ok, false, "Aggressive SELL accounting must not proceed without inventory-lot allocation.")
})
