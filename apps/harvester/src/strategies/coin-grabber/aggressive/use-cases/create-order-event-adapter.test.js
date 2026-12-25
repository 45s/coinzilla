import assert from "node:assert/strict"
import test from "node:test"
import { createAggressiveOrderEventAdapter } from "./create-order-event-adapter.js"

test("applies Aggressive BUY accounting and records the accepted execution once", async () => {
  const calls = []
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async (input) => {
      calls.push(["account", input])
      return {
        ok: true,
        data: {
          applied: true,
        },
      }
    },
    recordBuyExecutionFill: ({ fill }) => calls.push(["record-buy", fill]),
    recordSellExecutionFill: () => assert.fail("BUY must not record a SELL fill"),
  })
  const fill = {
    side: "BUY",
    id: "fill-1",
  }
  const result = await adapter.applyExecutionFill({
    fill,
    order: {},
    ownership: {},
  })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(([name]) => name), ["account", "record-buy"])
})

test("fails closed when Aggressive SELL allocation capability is missing", async () => {
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async () => ({
      ok: true,
    }),
  })
  const result = await adapter.applyExecutionFill({
    fill: {
      side: "SELL",
    },
    order: {},
    ownership: {
      inventoryLotId: "lot-1",
    },
  })
  assert.equal(result.ok, false)
  assert.match(result.errors?.[0]?.message ?? "", /allocation capability/)
})

test("fails closed when Aggressive BUY accounting capability is missing", async () => {
  const result = await createAggressiveOrderEventAdapter().applyExecutionFill({
    fill: { side: "BUY" },
    order: {},
    ownership: {},
  })
  assert.equal(result.ok, false, "An Aggressive fill without its accounting workflow must not be acknowledged.")
  assert.match(result.errors?.[0]?.message ?? "", /accounting workflow is unavailable/)
})

test("accounts Aggressive SELL allocations and records the execution only after commit", async () => {
  const calls = []
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async (input) => {
      calls.push(["account", input.allocations])
      return { ok: true }
    },
    resolveAggressiveSellFillAllocations: ({ inventoryLotId }) => [
      {
        inventoryLotId,
      },
    ],
    recordSellExecutionFill: ({ fill }) => calls.push(["record-sell", fill.id]),
  })
  const result = await adapter.applyExecutionFill({
    fill: {
      side: "SELL",
      id: "sell-fill-1",
    },
    order: {},
    ownership: {
      inventoryLotId: "lot-1",
    },
  })
  assert.equal(result.ok, true, "The SELL accounting commit must be returned unchanged.")
  assert.deepEqual(calls, [["account", [{ inventoryLotId: "lot-1" }]], ["record-sell", "sell-fill-1"]],
    "The SELL fill must be recorded only after its lot allocation is committed.")
})

test("returns the allocation failure when Aggressive SELL lot resolution throws", async () => {
  const adapter = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: async () => assert.fail("Accounting must not run without valid allocations."),
    resolveAggressiveSellFillAllocations: () => {
      throw new Error("lot allocation conflict")
    },
  })
  const result = await adapter.applyExecutionFill({
    fill: {
      side: "SELL",
    },
    order: {},
    ownership: {
      inventoryLotId: "lot-1",
    },
  })
  assert.equal(result.ok, false, "Invalid allocation evidence must fail the fill.")
  assert.match(result.errors?.[0]?.message ?? "", /lot allocation conflict/)
})

test("reconciles an Aggressive terminal BUY and pauses on a failed canonical reconciliation", async () => {
  const pauses = []
  const state = {
    reconciledTerminalOrderClientIds: new Set(),
  }
  const order = {
    side: "BUY",
    clientOrderId: "grid-buy-1",
    market: {
      symbol: "DOGEUSDT",
    },
  }
  const adapter = createAggressiveOrderEventAdapter({
    reconcileAggressiveGridBuyOrderTerminal: async () => ({
      ok: false,
      errors: [new Error("fill history unavailable")],
    }),
  })
  const result = await adapter.reconcileTerminalOrder({
    state,
    order,
    ownership: {
      purpose: "GRID_BUY",
    },
    pause: async (input) => {
      pauses.push(input)
    },
  })
  assert.equal(result.ok, false, "A failed canonical terminal reconciliation must remain a failure.")
  assert.equal(pauses.length, 1, "The strategy must pause after terminal reconciliation cannot be proven.")
  assert.equal(pauses[0].reason, "AGGRESSIVE_GRID_BUY_TERMINAL_RECONCILIATION_FAILED")
  assert.match(pauses[0].explanation, /^REASON: /)
  assert.match(result.errors?.[0]?.message ?? "", /^REASON: /)
  assert.equal(state.reconciledTerminalOrderClientIds.size, 0, "Failed reconciliation must not mark the order as reconciled.")
})
