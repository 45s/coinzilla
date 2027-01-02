import test from "node:test"
import assert from "node:assert/strict"
import { traceGridOrder } from "./trace-order.js"

test("emits a bounded DEBUG trace with a human-readable reason", () => {
  const records = []
  const context = {
    settings: {
      symbol: "TESTUSDT",
      settingsId: "grid-test",
    },
    logger: {
      debug: (record) => records.push(record),
      warn: () => assert.fail("Grid diagnostics must not use WARN."),
    },
    levelsInfo: new Map(),
  }
  traceGridOrder({
    context,
    stage: "order.decision.output",
    details: {
      outcome: "BLOCKED",
      reasonCode: "GRID_NOT_READY",
      reason: "Grid readiness is closed.",
    },
  })
  assert.equal(records.length, 1)
  assert.equal(records[0].message, "GRID_ORDER_TRACE order.decision.output")
  assert.equal(records[0].REASON, "REASON: Grid readiness is closed.")
  assert.equal(records[0].symbol, "TESTUSDT")
})

test("isolates diagnostic logger failures from trading flow", () => {
  assert.doesNotThrow(() => traceGridOrder({
    logger: {
      debug: () => { throw new Error("logger unavailable") },
    },
    stage: "order.output",
  }))
})
