import assert from "node:assert/strict"
import { test } from "node:test"

import { handleRecoverySellerOrderStatus } from "./create-order-event-workflow.js"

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
  const result = await handleRecoverySellerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "CG_conservative" }),
        },
      },
      pause: async () => {
        throw new Error("non-Recovery-Seller events must not pause this workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result, null, "Recovery Seller must not intercept order events owned by another strategy.")
})

test("returns an explicit non-terminal result for an owned Recovery Seller BUY order", async () => {
  const order = makeOrder()
  const result = await handleRecoverySellerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "RS_recoverySeller" }),
        },
        replacementIntents: new Set(),
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async () => {
        throw new Error("a NEW BUY order must not pause the Recovery Seller workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true, "A non-terminal owned Recovery Seller BUY event must return a successful lifecycle result.")
  assert.equal(result.data.recoverySellerOrder, true, "The event result must explicitly identify Recovery Seller ownership.")
  assert.equal(result.data.waitingForTerminalState, true, "A NEW BUY order must remain in the non-terminal event lifecycle.")
  assert.equal(result.data.terminalFillHistoryReconciled, false, "A non-terminal order must not claim terminal fill-history reconciliation.")
})
