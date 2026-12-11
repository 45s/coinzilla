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
