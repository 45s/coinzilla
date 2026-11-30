import assert from "node:assert/strict"
import test from "node:test"

import {
  createPhaseLogger,
  logShutdownStep,
} from "./shutdown-phase-logger.js"

test("routes phase transitions to the severity required by their outcome", () => {
  const records = []
  const logger = {
    debug: (record) => records.push({
      level: "debug",
      ...record,
    }),
    system: (record) => records.push({
      level: "system",
      ...record,
    }),
    warn: (record) => records.push({
      level: "warn",
      ...record,
    }),
    error: (record) => records.push({
      level: "error",
      ...record,
    }),
  }
  const logPhase = createPhaseLogger({
    logger,
    now: () => 25,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-phase-log-session",
  })

  for (const status of ["STARTED", "COMPLETED", "PENDING", "FAILED"]) {
    logPhase({
      phase: "JOURNAL_FLUSH",
      status,
      failureReason: status === "FAILED" ? "JOURNAL_NOT_DURABLE" : undefined,
    })
  }

  assert.deepEqual(
    records.map(({ level, phaseStatus }) => [level, phaseStatus]),
    [
      ["system", "STARTED"],
      ["system", "COMPLETED"],
      ["warn", "PENDING"],
      ["error", "FAILED"],
    ],
    "Phase transitions must use DEBUG, INFO, WARN and ERROR according to their operational outcome.",
  )
  assert.ok(
    records.every((record) => record.shutdownCorrelationId === "shutdown-phase-log-session"),
    "Every phase transition must preserve its shutdown correlation identity.",
  )
})

test("logs lifecycle failures at ERROR with original cause and safe context", () => {
  const records = []
  const cause = new Error("underlying journal sync failure")
  const failure = Object.assign(new Error("Journal flush failed", { cause }), {
    code: "JOURNAL_NOT_DURABLE",
    context: {
      phase: "JOURNAL_FLUSH",
    },
  })

  logShutdownStep({
    logger: {
      error: (record) => records.push(record),
    },
    now: () => 40,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-step-log-session",
    step: "FLUSH_JOURNAL",
    status: "FAILED",
    startedAt: 20,
    error: failure,
  })

  assert.equal(records.length, 1, "A failed lifecycle step must emit one owning-boundary error record.")
  assert.equal(records[0].failureCode, "JOURNAL_NOT_DURABLE", "The log must preserve the stable failure code.")
  assert.equal(records[0].error, failure, "The log must retain the original failure object.")
  assert.equal(records[0].cause, cause, "The log must retain the original cause relationship.")
  assert.deepEqual(records[0].failureContext, {
    phase: "JOURNAL_FLUSH",
  }, "The log must include only the bounded safe error context.")
  assert.equal(records[0].durationMs, 20, "The failed transition must report its measured duration.")
})

test("uses a stable step failure code when the thrown error has no code", () => {
  const records = []
  logShutdownStep({
    logger: {
      error: (record) => records.push(record),
    },
    now: () => 10,
    shutdownRequestedAt: 5,
    shutdownCorrelationId: "shutdown-step-fallback-session",
    step: "STOP_MARKET_INTAKE",
    status: "FAILED",
    error: new Error("market unsubscribe failed"),
  })

  assert.equal(records[0].failureCode, "SHUTDOWN_STEP_FAILED", "Uncoded native errors must use a stable lifecycle fallback code.")
})
