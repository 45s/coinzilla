import test from "node:test"
import assert from "node:assert/strict"
import { recordSubmittedOrder } from "./order-acknowledgement.js"

test("records exact broker acknowledgement terms on the owned level", () => {
  const records = []
  const context = {
    settings: {
      symbol: "BTCUSDT",
      settingsId: "grid-settings-1",
    },
    logger: {
      debug: (record) => records.push(record),
      info: (record) => records.push(record),
    },
  }
  const level = { orders: [] }
  const submitted = {
    id: "broker-order-1",
    clientOrderId: "client-order-1",
    type: "LIMIT",
    quantity: "1",
    price: "10",
  }
  const result = recordSubmittedOrder({
    context,
    level,
    side: "BUY",
    price: "10",
    quantity: "1",
    submitted,
  })
  assert.equal(result, submitted)
  assert.equal(level.orders[0].id, "broker-order-1")
  assert.equal(level.orders[0].clientOrderId, "client-order-1")
  assert.equal(records.some((record) => record.message === "GRID_ORDER_TRACE order.acknowledgement.output"), true)
})
