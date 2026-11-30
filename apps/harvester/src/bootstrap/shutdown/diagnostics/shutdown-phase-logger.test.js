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
  const phaseCause = new Error("underlying phase journal failure")
  const phaseFailure = Object.assign(new Error("phase journal failure", { cause: phaseCause }), {
    code: "JOURNAL_NOT_DURABLE",
    context: {
      phase: "JOURNAL_FLUSH",
    },
  })
  const logPhase = createPhaseLogger({
    logger,
    now: () => 25,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-phase-log-session",
  })

  for (const status of ["STARTED", "COMPLETED", "PENDING", "FAILED"]) {
    const pendingOperation = status === "STARTED" || status === "PENDING"
    logPhase({
      phase: "JOURNAL_FLUSH",
      status,
      startedAt: 15,
      endedAt: status === "STARTED" ? undefined : 25,
      timeoutMs: 50,
      pendingOperationId: "JOURNAL_FLUSH",
      pendingOperation,
      pendingOperationStatus: status === "STARTED"
        ? "RUNNING"
        : pendingOperation ? "PENDING" : "SETTLED",
      failureCode: status === "FAILED" ? phaseFailure.code : undefined,
      error: status === "FAILED" ? phaseFailure : undefined,
      cause: status === "FAILED" ? phaseCause : undefined,
      failureContext: status === "FAILED" ? phaseFailure.context : undefined,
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
  assert.equal(records[0].startedAt, 15, "A phase STARTED record must retain its start timestamp.")
  assert.equal(records[0].timeoutMs, 50, "A bounded phase STARTED record must expose its deadline.")
  assert.equal(records[0].pendingOperationId, "JOURNAL_FLUSH", "A phase STARTED record must identify its operation.")
  assert.equal(records[0].pendingOperation, true, "A phase STARTED record must expose the running operation.")
  assert.equal(records[0].pendingOperationStatus, "RUNNING", "A phase STARTED record must expose its running status.")
  assert.equal(records[1].endedAt, 25, "A phase terminal record must retain its end timestamp.")
  assert.equal(records[1].pendingOperation, false, "A completed operation must no longer be marked pending.")
  assert.equal(records[1].pendingOperationStatus, "SETTLED", "A completed operation must report its settled status.")
  assert.equal(records[2].pendingOperationStatus, "PENDING", "A retry blocked by a pending operation must expose PENDING status.")
  assert.equal(records[3].failureCode, "JOURNAL_NOT_DURABLE", "A failed phase transition must expose its stable error code.")
  assert.equal(records[3].error, phaseFailure, "A failed phase transition must retain its original error.")
  assert.equal(records[3].cause, phaseCause, "A failed phase transition must retain its original cause.")
  assert.deepEqual(records[3].failureContext, {
    phase: "JOURNAL_FLUSH",
  }, "A failed phase transition must preserve bounded safe context.")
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
  assert.equal(records[0].startedAt, 20, "A lifecycle failure record must retain its start timestamp.")
  assert.equal(records[0].endedAt, 40, "A lifecycle failure record must retain its end timestamp.")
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
