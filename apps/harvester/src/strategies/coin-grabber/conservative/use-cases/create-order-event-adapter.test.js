import assert from "node:assert/strict"
import test from "node:test"
import { createConservativeOrderEventAdapter } from "./create-order-event-adapter.js"

test("records accepted BUY accounting and clears only Conservative completed-cycle state", async () => {
  const state = {
    completedRecoverySellSymbols: new Set(["ADAUSDT"]),
    completedRecoverySellOrdersBySymbol: new Map([
      ["ADAUSDT", {
        clientOrderId: "sell-1",
      }],
    ]),
  }
  const recorded = []
  const adapter = createConservativeOrderEventAdapter({
    state,
    updateTradingAccounting: async () => ({
      ok: true,
      data: {
        applied: true,
      },
    }),
    recordBuyExecutionFill: ({ fill }) => recorded.push(fill),
    recordSellExecutionFill: () => assert.fail("BUY must not record a SELL fill"),
  })
  const fill = {
    side: "BUY",
    market: {
      symbol: "ADAUSDT",
    },
  }
  const result = await adapter.applyExecutionFill({ fill })
  assert.equal(result.ok, true)
  assert.deepEqual(recorded, [fill])
  assert.equal(state.completedRecoverySellSymbols.has("ADAUSDT"), false)
  assert.equal(state.completedRecoverySellOrdersBySymbol.has("ADAUSDT"), false)
})

test("does not mutate Conservative cycle state when accounting fails", async () => {
  const state = {
    completedRecoverySellSymbols: new Set(["ADAUSDT"]),
    completedRecoverySellOrdersBySymbol: new Map([
      ["ADAUSDT", {
        clientOrderId: "sell-1",
      }],
    ]),
  }
  const adapter = createConservativeOrderEventAdapter({
    state,
    updateTradingAccounting: async () => ({
      ok: false,
      errors: [new Error("reconciliation required")],
    }),
    recordBuyExecutionFill: () => assert.fail("Failed accounting must not record a fill"),
    recordSellExecutionFill: () => assert.fail("BUY must not record a SELL fill"),
  })
  const result = await adapter.applyExecutionFill({
    fill: {
      side: "BUY",
      market: {
        symbol: "ADAUSDT",
      },
    },
  })
  assert.equal(result.ok, false)
  assert.equal(state.completedRecoverySellSymbols.has("ADAUSDT"), true)
})
