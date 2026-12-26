import assert from "node:assert/strict"
import test from "node:test"

import {
  createStrategyShutdownDiagnosticRecord,
  logStrategyShutdownDiagnostic,
} from "./strategy-shutdown-diagnostics.js"

test("strategy shutdown diagnostics bound safety evidence and failure details", () => {
  const record = createStrategyShutdownDiagnosticRecord({
    shutdownCorrelationId: "shutdown-1",
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "legacy-position-reducer" },
    status: "FAILED",
    startedAt: 100,
    timeoutMs: 500,
    now: () => 150,
    error: Object.assign(
      new Error("x".repeat(400)),
      { code: "E".repeat(150) },
    ),
    safetySnapshot: [{
      strategyId: "legacy-position-reducer",
      status: "BLOCKED",
      blockers: Array.from({ length: 20 }, (_, index) => ({
        code: "BLOCKER_" + index,
        message: "b".repeat(400),
      })),
      orders: Array.from({ length: 20 }, (_, index) => ({
        symbol: "PAIR" + index,
        side: "SELL",
      })),
    }],
  })

  assert.equal(record.elapsedMs, 50)
  assert.equal(record.failureCode.length, 100)
  assert.equal(record.safetySnapshot[0].blockers.length, 10)
  assert.equal(record.safetySnapshot[0].orders.length, 10)
  assert.ok(record.safetySnapshot[0].blockers[0].message.length <= 240)
})

test("strategy shutdown diagnostic logging is best-effort and cannot interrupt shutdown", () => {
  let logged
  logStrategyShutdownDiagnostic({
    logger: {
      debug: (record) => {
        logged = record
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_STARTED",
    participant: { strategyId: "legacy-position-reducer" },
    status: "WAITING",
  })
  assert.equal(logged.strategyId, "legacy-position-reducer")

  assert.doesNotThrow(() => logStrategyShutdownDiagnostic({
    logger: {
      debug: () => {
        throw new Error("logger unavailable")
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_STARTED",
    status: "WAITING",
  }))
})
