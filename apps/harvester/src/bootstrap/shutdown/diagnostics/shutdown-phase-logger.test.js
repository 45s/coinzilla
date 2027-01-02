import assert from "node:assert/strict"
import test from "node:test"

import {
  createPhaseLogger,
  logShutdownStep,
} from "./shutdown-phase-logger.js"

function createTestLogger(records) {
  return {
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
}

function getPendingOperationStatus(status) {
  if (status === "STARTED") {
    return "RUNNING"
  }
  if (status === "PENDING") {
    return "PENDING"
  }
  return "SETTLED"
}

function createPhaseFailure() {
  const cause = new Error("underlying phase journal failure")
  const error = Object.assign(new Error("phase journal failure", { cause }), {
    code: "JOURNAL_NOT_DURABLE",
  })
  return {
    cause,
    error,
  }
}

function assertPhaseLogRecords({ records,
  phaseFailure } = {}) {
  assert.deepEqual(
    records.filter(({ level }) => level !== "debug").map(({ level,
      phaseStatus }) => [level, phaseStatus]),
    [
      ["system", "STARTED"],
      ["system", "COMPLETED"],
      ["warn", "PENDING"],
      ["warn", "PENDING_OPERATION_SETTLED"],
      ["error", "FAILED"],
    ],
    "Phase transitions must use INFO, WARN and ERROR according to their operational outcome.",
  )
  const operationalRecords = records.filter(({ level }) => level !== "debug")
  assert.ok(
    operationalRecords.every((record) => typeof record.timestamp === "string" && Number.isFinite(Date.parse(record.timestamp))),
    "Every phase transition must include a valid UTC timestamp.",
  )
  assert.ok(
    operationalRecords.every((record) => record.shutdownCorrelationId === "shutdown-phase-log-session"),
    "Every phase transition must preserve its shutdown correlation identity.",
  )
  assert.equal(operationalRecords[0].startedAt, 15, "A phase STARTED record must retain its start timestamp.")
  assert.equal(operationalRecords[0].timeoutMs, 50, "A bounded phase STARTED record must expose its deadline.")
  assert.equal(operationalRecords[0].pendingOperationId, "JOURNAL_FLUSH", "A phase STARTED record must identify its operation.")
  assert.equal(operationalRecords[0].pendingOperation,
    true, "A phase STARTED record must expose the running operation.")
  assert.equal(operationalRecords[0].pendingOperationStatus, "RUNNING", "A phase STARTED record must expose its running status.")
  assert.equal(operationalRecords[1].endedAt, 25, "A phase terminal record must retain its end timestamp.")
  assert.equal(operationalRecords[1].pendingOperation,
    false, "A completed operation must no longer be marked pending.")
  assert.equal(operationalRecords[1].pendingOperationStatus, "SETTLED", "A completed operation must report its settled status.")
  assert.equal(operationalRecords[2].pendingOperationStatus, "PENDING", "A pending retry must expose PENDING status.")
  assert.equal(operationalRecords[3].pendingOperation,
    false, "A late-settled operation must no longer be marked pending.")
  assert.equal(operationalRecords[3].pendingOperationStatus, "SETTLED", "A late-settled operation must expose SETTLED status.")
  assert.equal(operationalRecords[4].failureCode, "JOURNAL_NOT_DURABLE", "A failed phase must expose its stable error code.")
  assert.equal(operationalRecords[4].error, phaseFailure.error, "A failed phase must retain its original error.")
  assert.equal(operationalRecords[4].cause, phaseFailure.cause, "A failed phase must retain its original cause.")
}

test("routes phase transitions with timing and pending identity at the required severity", () => {
  const records = []
  const phaseFailure = createPhaseFailure()
  const logPhase = createPhaseLogger({
    logger: createTestLogger(records),
    now: () => 25,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-phase-log-session",
  })

  for (const status of ["STARTED", "COMPLETED", "PENDING", "PENDING_OPERATION_SETTLED", "FAILED"]) {
    const pendingOperation = status === "STARTED" || status === "PENDING"
    logPhase({
      phase: "JOURNAL_FLUSH",
      status,
      startedAt: 15,
      endedAt: status === "STARTED" ? undefined : 25,
      timeoutMs: 50,
      pendingOperationId: "JOURNAL_FLUSH",
      pendingOperation,
      pendingOperationStatus: getPendingOperationStatus(status),
      failureCode: status === "FAILED" ? phaseFailure.error.code : undefined,
      error: status === "FAILED" ? phaseFailure.error : undefined,
      cause: status === "FAILED" ? phaseFailure.cause : undefined,
      failureReason: status === "FAILED" ? "JOURNAL_NOT_DURABLE" : undefined,
    })
  }

  assertPhaseLogRecords({
    records,
    phaseFailure,
  })
})

test("logs lifecycle failures at ERROR with original cause", () => {
  const records = []
  const cause = new Error("underlying journal sync failure")
  const failure = Object.assign(new Error("Journal flush failed", { cause }), {
    code: "JOURNAL_NOT_DURABLE",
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
  assert.equal(records[0].error,
    failure, "The log must retain the original failure object.")
  assert.equal(records[0].cause,
    cause, "The log must retain the original cause relationship.")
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


test("emits a correlated DEBUG diagnostic for each phase transition without replacing operator events", () => {
  const records = []
  const logPhase = createPhaseLogger({
    logger: createTestLogger(records),
    now: () => 30,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "debug-shutdown-session",
  })
  logPhase({ phase: "STRATEGY_SHUTDOWN_SAFETY",
    status: "TIMED_OUT",
    startedAt: 12,
    timeoutMs: 5000,
    pendingOperation: true,
    pendingOperationStatus: "PENDING" })
  const debug = records.find(({ level }) => level === "debug")
  assert.equal(debug.diagnosticArea, "HARVESTER_SHUTDOWN")
  assert.equal(debug.diagnosticEvent, "SHUTDOWN_PHASE_TRANSITION")
  assert.equal(debug.shutdownCorrelationId, "debug-shutdown-session")
  assert.equal(debug.shutdownPhase, "STRATEGY_SHUTDOWN_SAFETY")
  assert.equal(debug.phaseStatus, "TIMED_OUT")
  assert.equal(debug.timeoutMs, 5000)
  assert.equal(debug.pendingOperation, true)
})


test("isolates failures from every shutdown diagnostic transport", () => {
  const phaseLogger = createPhaseLogger({
    logger: {
      debug() {
        throw new Error("debug transport unavailable")
      },
      system() {
        throw new Error("system transport unavailable")
      },
      warn() {
        throw new Error("warning transport unavailable")
      },
      error() {
        throw new Error("error transport unavailable")
      },
    },
    now: () => 30,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-transport-failure-session",
  })

  assert.doesNotThrow(() => phaseLogger({
    phase: "RUNTIME_STOP",
    status: "STARTED",
  }))
  assert.doesNotThrow(() => phaseLogger({
    phase: "RUNTIME_STOP",
    status: "PENDING",
  }))
  assert.doesNotThrow(() => phaseLogger({
    phase: "RUNTIME_STOP",
    status: "FAILED",
  }))
})

test("does not let a failed lifecycle ERROR transport replace the original shutdown outcome", () => {
  assert.doesNotThrow(() => logShutdownStep({
    logger: {
      debug() {
        throw new Error("debug transport unavailable")
      },
      error() {
        throw new Error("error transport unavailable")
      },
    },
    now: () => 40,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "shutdown-step-transport-failure-session",
    step: "FLUSH_JOURNAL",
    status: "FAILED",
    error: new Error("journal flush failed"),
  }))
})
