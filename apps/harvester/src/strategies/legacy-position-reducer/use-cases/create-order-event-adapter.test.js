import assert from "node:assert/strict"
import test from "node:test"
import { toResult } from "@coinzilla/utils"
import { createLegacyPositionReducerOrderEventAdapter } from "./create-order-event-adapter.js"

test("stages LPR SELL fills until terminal mixed-sell reconciliation", async () => {
  const staged = []
  const adapter = createLegacyPositionReducerOrderEventAdapter({
    recordSellExecutionFill: ({ fill }) => staged.push(fill),
  })
  const fill = { side: "SELL" }
  const result = await adapter.applyExecutionFill({ fill })
  assert.equal(result.ok, true, "An LPR SELL fill must be staged, not immediately posted as completed mixed-sell accounting.")
  assert.deepEqual(staged, [fill], "The canonical LPR SELL fill must be retained for terminal reconciliation.")
  assert.equal(result.data.stagedForTerminalReconciliation, true, "The shared workflow must know that terminal reconciliation owns this SELL fill.")
})

test("latches durable LPR STOP and pauses when terminal mixed-sell reconciliation fails", async () => {
  const stops = []
  const pauses = []
  const adapter = createLegacyPositionReducerOrderEventAdapter({
    reconcileLegacyPositionReducerMixedSell: async () => toResult({
      error: new Error("mixed allocation mismatch"),
    }),
    latchLegacyPositionReducerStop: async (input) => {
      stops.push(input)
      return toResult({ data: { durable: true } })
    },
  })
  const order = {
    clientOrderId: "lpr-sell-1",
    side: "SELL",
    status: "FILLED",
    market: { symbol: "ADAUSDT" },
  }
  const result = await adapter.reconcileTerminalOrder({
    state: { reconciledTerminalOrderClientIds: new Set() },
    pause: async (input) => pauses.push(input),
    order,
    canonicalFills: [],
  })
  assert.equal(result.ok, false, "An unreconciled LPR mixed SELL must fail closed.")
  assert.equal(stops.length, 1, "The LPR adapter must durably latch STOP before returning the terminal reconciliation failure.")
  assert.equal(pauses.length, 1, "The LPR adapter must pause the affected market after terminal accounting failure.")
  assert.equal(pauses[0].reason, "RS_TERMINAL_MIXED_SELL_RECONCILIATION_FAILED", "The failure must preserve the stable terminal mixed-sell STOP reason.")
})
