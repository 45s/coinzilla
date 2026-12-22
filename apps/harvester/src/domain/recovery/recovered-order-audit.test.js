import assert from "node:assert/strict"
import test from "node:test"
import { createExpectedOrderCommitments } from "./recovered-order-audit.js"
import { requireAmount } from "./recovered-audit-decimals.js"

function makeOpenOrder({
  clientOrderId,
  brokerOrderId,
  side,
  originalQuantity,
  executedQuantity,
  price,
}) {
  return {
    clientOrderId,
    brokerOrderId,
    status: "OPEN",
    type: "LIMIT",
    side,
    originalQuantity: { amount: originalQuantity },
    executedQuantity: { amount: executedQuantity },
    limitPrice: { amount: price },
    market: {
      baseAsset: { code: "BTC" },
      quoteAsset: { code: "USDT" },
    },
  }
}

test("recovered order commitments aggregate exact remaining BUY quote and SELL base reservations", () => {
  const buy = makeOpenOrder({
    clientOrderId: "buy-1",
    brokerOrderId: "broker-buy-1",
    side: "BUY",
    originalQuantity: "0.5",
    executedQuantity: "0.1",
    price: "100.25",
  })
  const sell = makeOpenOrder({
    clientOrderId: "sell-1",
    brokerOrderId: "broker-sell-1",
    side: "SELL",
    originalQuantity: "2",
    executedQuantity: "0.25",
    price: "101",
  })
  const registry = {
    orders: [buy, sell],
    getActiveOrders: () => [buy, sell],
  }
  const result = createExpectedOrderCommitments({
    recoveredState: { orderRegistry: registry },
  })
  assert.equal(result.expectedByBrokerId.size, 2)
  assert.equal(result.expectedLocked.get("USDT"), "40.1")
  assert.equal(result.expectedLocked.get("BTC"), "1.75")
})

test("recovered order audit rejects non-string decimal evidence", () => {
  assert.throws(
    () => requireAmount({
      value: 1,
      field: "originalQuantity",
    }),
    /exact decimal string/,
  )
})
