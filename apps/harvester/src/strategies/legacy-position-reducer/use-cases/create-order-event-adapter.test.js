import assert from "node:assert/strict"
import test from "node:test"
import { createLegacyPositionReducerOrderEventAdapter } from "./create-order-event-adapter.js"

test("routes LPR BUY fills through the LPR accounting workflow", async () => {
  const calls = []
  const adapter = createLegacyPositionReducerOrderEventAdapter({
    updateLegacyPositionReducerAccounting: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: {
          applied: true,
        },
      }
    },
  })
  const input = {
    fill: {
      side: "BUY",
    },
    order: {},
    ownership: {},
  }
  const result = await adapter.applyExecutionFill(input)
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [input])
})

test("stages LPR SELL fills for terminal mixed-allocation reconciliation", async () => {
  const recorded = []
  const adapter = createLegacyPositionReducerOrderEventAdapter({
    recordSellExecutionFill: ({ fill }) => recorded.push(fill),
  })
  const fill = {
    side: "SELL",
    id: "sell-fill-1",
  }
  const result = await adapter.applyExecutionFill({ fill })
  assert.equal(result.ok, true)
  assert.equal(result.data.stagedForTerminalReconciliation, true)
  assert.deepEqual(recorded, [fill])
})

test("handles terminal LPR BUY reconciliation without Conservative fallback", async () => {
  const adapter = createLegacyPositionReducerOrderEventAdapter()
  const result = await adapter.reconcileTerminalOrder({
    order: {
      side: "BUY",
      clientOrderId: "lpr-buy-terminal",
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.handled, true)
  assert.equal(result.data.legacyPositionReducerOrder, true)
})
