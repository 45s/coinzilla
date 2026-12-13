import assert from "node:assert/strict"
import { test } from "node:test"

import { handleLegacyPositionReducerOrderStatus } from "./create-order-event-workflow.js"

function makeOrder() {
  return {
    clientOrderId: "buy-1",
    brokerOrderId: "broker-buy-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "BUY",
    status: "NEW",
    originalQuantity: { amount: "1" },
    executedQuantity: { amount: "0" },
  }
}

test("does not claim ownership of order events from another strategy", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "CG_conservative" }),
        },
      },
      pause: async () => {
        throw new Error("non-LPR events must not pause this workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result, null, "Legacy Position Reducer must not intercept order events owned by another strategy.")
})

test("returns an explicit non-terminal result for an owned Legacy Position Reducer BUY order", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "legacy-position-reducer" }),
        },
        replacementIntents: new Set(),
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async () => {
        throw new Error("a NEW BUY order must not pause the Legacy Position Reducer workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true, "A non-terminal owned Legacy Position Reducer BUY event must return a successful lifecycle result.")
  assert.equal(result.data.legacyPositionReducerOrder, true, "The event result must explicitly identify Legacy Position Reducer ownership.")
  assert.equal(result.data.waitingForTerminalState, true, "A NEW BUY order must remain in the non-terminal event lifecycle.")
  assert.equal(result.data.terminalFillHistoryReconciled, false, "A non-terminal order must not claim terminal fill-history reconciliation.")
})

test("dispatches historical RS-owned order events through the canonical LPR lifecycle", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "RS_recoverySeller" }),
        },
        replacementIntents: new Set(),
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async () => {
        throw new Error("a historical NEW BUY order must not pause the Legacy Position Reducer workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.legacyPositionReducerOrder, true)
  assert.equal(result.data.waitingForTerminalState, true)
  assert.equal(result.data.terminalFillHistoryReconciled, false)
})

