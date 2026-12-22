import assert from "node:assert/strict"
import test from "node:test"
import { handleConservativeOrderStatus } from "./create-order-status-workflow.js"

test("Conservative strategy owns partial BUY waiting lifecycle", async () => {
  const order = {
    side: "BUY",
    status: "PARTIALLY_FILLED",
    market: {
      id: "btc-market",
      symbol: "BTCUSDT",
    },
    executedQuantity: { amount: "0.5" },
  }
  const dependencies = {
    state: {
      replacementIntents: new Set(),
      registry: { getActiveOrders: () => [] },
    },
    isStopping: () => false,
  }
  const result = await handleConservativeOrderStatus({
    dependencies,
    order,
    symbol: "BTCUSDT",
    recoveryMode: false,
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.waitingForFullFill, true)
  assert.equal(result.data.order, order)
})
