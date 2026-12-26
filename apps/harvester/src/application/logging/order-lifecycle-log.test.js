import assert from "node:assert/strict"
import test from "node:test"

import { createOrderLifecycleLogData } from "./order-lifecycle-log.js"

test("marks missing order ownership as unresolved instead of omitting it for a scoped logger", () => {
  const data = createOrderLifecycleLogData({
    order: {
      originalQuantity: { amount: "1" },
      executedQuantity: { amount: "0.5" },
      status: "CANCELED",
      brokerOrderId: "broker-order-1",
      clientOrderId: "client-order-1",
      market: { symbol: "DOGEUSDT" },
      side: "SELL",
      limitPrice: { amount: "0.1" },
    },
    status: "CANCELLED",
  })

  assert.equal(data.strategyId, null)
  assert.equal(data.strategyOwnershipStatus, "UNRESOLVED")
})

test("retains the canonical strategy owner in order lifecycle log facts", () => {
  const data = createOrderLifecycleLogData({
    order: {
      originalQuantity: { amount: "1" },
      executedQuantity: { amount: "0.5" },
      status: "CANCELED",
      brokerOrderId: "broker-order-2",
      clientOrderId: "client-order-2",
      market: { symbol: "DOGEUSDT" },
      side: "SELL",
      limitPrice: { amount: "0.1" },
    },
    ownership: { strategyId: "legacy-position-reducer" },
    status: "CANCELLED",
  })

  assert.equal(data.strategyId, "legacy-position-reducer")
  assert.equal(data.strategyOwnershipStatus, "RESOLVED")
})
