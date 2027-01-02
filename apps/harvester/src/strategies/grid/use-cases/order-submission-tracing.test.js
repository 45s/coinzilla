import test from "node:test"
import assert from "node:assert/strict"
import { traceGridSubmissionInput } from "./order-submission-tracing.js"

test("emits a structured submission input trace", () => {
  const records = []
  const context = {
    settings: { symbol: "BTCUSDT",
      settingsId: "grid-settings-1" },
    logger: { debug: (record) => records.push(record) },
  }
  traceGridSubmissionInput({
    context,
    order: { side: "BUY",
      type: "LIMIT",
      price: "10",
      quantity: "1",
      timeInForce: "GTC" },
    startedAt: 123,
  })
  assert.equal(records[0].message, "GRID_ORDER_TRACE order.submission.input")
  assert.equal(records[0].side, "BUY")
  assert.equal(typeof records[0].REASON, "string")
})
