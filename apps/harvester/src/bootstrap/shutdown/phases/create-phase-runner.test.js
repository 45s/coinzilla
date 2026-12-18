import assert from "node:assert/strict"
import test from "node:test"

import { createPhaseRunner } from "./create-phase-runner.js"
import { createPhaseRunner as createCompatibilityPhaseRunner } from "../create-shutdown-phase-runner.js"

test("keeps the legacy phase-runner entry point compatible", () => {
  assert.equal(createCompatibilityPhaseRunner, createPhaseRunner, "The compatibility entry point must resolve to the extracted phase runner.")
})

test("records correlated start and completion for a shutdown phase", async () => {
  let currentTime = 10
  const records = []
  const phaseRunner = createPhaseRunner({
    logger: {
      debug: (record) => records.push({
        level: "debug",
        ...record,
      }),
      system: (record) => records.push({
        level: "system",
        ...record,
      }),
      error: (record) => records.push({
        level: "error",
        ...record,
      }),
    },
    now: () => currentTime,
    shutdownRequestedAt: 5,
    shutdownCorrelationId: "runtime-session-test",
  })

  const result = await phaseRunner.runPhase({
    phase: "TEST_PHASE",
    operation: async () => {
      currentTime = 17
      return { ok: true }
    },
  })

  assert.deepEqual(result, { ok: true }, "The phase runner must preserve the operation result.")
  const operationalRecords = records.filter(({ diagnosticEvent }) => diagnosticEvent === undefined)
  const debugRecords = records.filter(({ diagnosticEvent }) => diagnosticEvent === "SHUTDOWN_PHASE_TRANSITION")
  assert.equal(debugRecords.length, 2, "Each phase transition must also emit one DEBUG diagnostic.")
  assert.deepEqual(
    operationalRecords.map(({ phaseStatus }) => phaseStatus),
    ["STARTED", "COMPLETED"],
    "The phase runner must log the start and successful completion exactly once.",
  )
  assert.deepEqual(
    operationalRecords.map(({ level }) => level),
    ["system", "system"],
    "A phase start must be diagnostic DEBUG and completion must be operational INFO.",
  )
  assert.equal(operationalRecords[0].startedAt, 10, "The STARTED record must include the phase start timestamp.")
  assert.equal(operationalRecords[0].timeoutMs, 30_000, "The STARTED record must include the bounded phase timeout.")
  assert.equal(operationalRecords[0].pendingOperationId, "TEST_PHASE", "The STARTED record must identify the pending operation.")
  assert.equal(operationalRecords[0].pendingOperation, true, "The STARTED record must expose that the operation is running.")
  assert.equal(operationalRecords[0].pendingOperationStatus, "RUNNING", "The STARTED record must expose the pending status.")
  assert.equal(operationalRecords[1].endedAt, 17, "The COMPLETED record must include the phase end timestamp.")
  assert.equal(operationalRecords[1].pendingOperation, false, "The COMPLETED record must confirm the operation settled.")
  assert.equal(operationalRecords[1].pendingOperationStatus, "SETTLED", "The COMPLETED record must expose the settled status.")
  assert.equal(operationalRecords[1].durationMs, 7, "The completion record must report the measured phase duration.")
  assert.equal(
    operationalRecords[1].shutdownCorrelationId,
    "runtime-session-test",
    "Every phase record must carry the shutdown correlation identity.",
  )
})

test("records the failure reason and preserves the original shutdown phase error", async () => {
  const records = []
  const failure = Object.assign(new Error("Journal flush failed"), {
    code: "JOURNAL_NOT_DURABLE",
  })
  const phaseRunner = createPhaseRunner({
    logger: {
      debug: (record) => records.push({
        level: "debug",
        ...record,
      }),
      system: (record) => records.push({
        level: "system",
        ...record,
      }),
      error: (record) => records.push({
        level: "error",
        ...record,
      }),
    },
    now: () => 20,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "runtime-session-failure",
  })

  await assert.rejects(
    phaseRunner.runPhase({
      phase: "JOURNAL_FLUSH",
      operation: async () => {
        throw failure
      },
    }),
    (error) => error === failure,
    "The phase runner must reject with the original operation error.",
  )

  const failureRecord = records.findLast(({ phaseStatus }) => phaseStatus === "FAILED")
  assert.equal(failureRecord.phaseStatus, "FAILED", "A rejected phase must be logged as failed.")
  assert.equal(failureRecord.level, "error", "A failed bounded phase must be visible at ERROR severity.")
  assert.equal(
    failureRecord.failureReason,
    "JOURNAL_NOT_DURABLE",
    "A failed phase must expose its stable error code.",
  )
  assert.equal(failureRecord.failureCode, "JOURNAL_NOT_DURABLE", "A failed phase must expose its stable machine-readable code.")
  assert.equal(failureRecord.error, failure, "A failed phase record must preserve the original error object.")
})

test("uses a stable failure code when a bounded phase throws an uncoded native error", async () => {
  const records = []
  const phaseRunner = createPhaseRunner({
    logger: {
      debug: (record) => records.push({
        level: "debug",
        ...record,
      }),
      system: (record) => records.push({
        level: "system",
        ...record,
      }),
      error: (record) => records.push({
        level: "error",
        ...record,
      }),
    },
    now: () => 20,
    shutdownRequestedAt: 10,
    shutdownCorrelationId: "runtime-session-uncoded-failure",
  })

  await assert.rejects(
    phaseRunner.runPhase({
      phase: "MARKET_INTAKE_STOP",
      operation: async () => {
        throw new Error("synthetic stop failure")
      },
    }),
    (error) => error.message === "synthetic stop failure",
    "The phase runner must propagate the original native failure.",
  )

  const failureRecord = records.findLast(({ phaseStatus }) => phaseStatus === "FAILED")
  assert.equal(failureRecord.phaseStatus, "FAILED", "The failed phase must emit a terminal FAILED transition.")
  assert.equal(failureRecord.failureReason, "SHUTDOWN_PHASE_FAILED", "An uncoded phase failure must use the stable fallback code.")
  assert.equal(failureRecord.level, "error", "An uncoded phase failure must remain visible at ERROR severity.")
})
