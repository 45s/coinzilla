import assert from "node:assert/strict"
import test from "node:test"
import { createConservativeOrderEventAdapter } from "./create-order-event-adapter.js"

test("applies Conservative fills and clears only Conservative recovery-sell state after BUY", async () => {
  const buyFills = []
  const sellFills = []
  const state = {
    completedRecoverySellSymbols: new Set(["ADAUSDT"]),
    completedRecoverySellOrdersBySymbol: new Map([["ADAUSDT", ["sell-1"]]]),
  }
  const adapter = createConservativeOrderEventAdapter({
    state,
    updateTradingAccounting: async () => ({
      ok: true,
      data: { applied: true },
    }),
    recordBuyExecutionFill: ({ fill }) => buyFills.push(fill),
    recordSellExecutionFill: ({ fill }) => sellFills.push(fill),
  })
  const buy = {
    side: "BUY",
    market: { symbol: "ADAUSDT" },
  }
  const sell = {
    side: "SELL",
    market: { symbol: "ADAUSDT" },
  }
  await adapter.applyExecutionFill({ fill: buy })
  await adapter.applyExecutionFill({ fill: sell })
  assert.deepEqual(buyFills, [buy], "Conservative BUY identity must be recorded by its own adapter.")
  assert.deepEqual(sellFills, [sell], "Conservative SELL identity must be recorded by its own adapter.")
  assert.equal(state.completedRecoverySellSymbols.has("ADAUSDT"), false, "A Conservative BUY must clear only its own completed recovery-sell marker.")
  assert.equal(state.completedRecoverySellOrdersBySymbol.has("ADAUSDT"), false, "A Conservative BUY must clear only its own completed recovery-sell orders.")
})
