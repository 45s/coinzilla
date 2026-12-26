import assert from "node:assert/strict"
import test from "node:test"

import { executePhaseOperation, isPhaseFailureResult } from "./execute-phase.js"

function createPhaseDependencies({ pendingPhaseOperations = new Map(), logPhase = () => {} } = {}) {
  return {
    pendingPhaseOperations,
    phaseTimeoutMs: 1_000,
    now: () => 10,
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
    logPhase,
  }
}

test("returns the original successful result and records ordered phase transitions", async () => {
  const records = []
  const result = await executePhaseOperation({
    ...createPhaseDependencies({
      logPhase: (record) => records.push(record),
    }),
    phase: "MARKET_WORK_DRAIN",
    operation: async () => ({
      ok: true,
      drained: 3,
    }),
  })

  assert.deepEqual(
    result,
    {
      ok: true,
      drained: 3,
    },
    "A successful phase must preserve its operation result.",
  )
  assert.deepEqual(
    records.map(({ status }) => status),
    ["STARTED", "COMPLETED"],
    "A successful phase must emit ordered start and completion transitions.",
  )
})

test("preserves the original failure and emits its stable code", async () => {
  const records = []
  const failure = Object.assign(new Error("market work failed"), {
    code: "MARKET_WORK_DRAIN_FAILED",
  })

  await assert.rejects(
    executePhaseOperation({
      ...createPhaseDependencies({
        logPhase: (record) => records.push(record),
      }),
      phase: "MARKET_WORK_DRAIN",
      operation: async () => {
        throw failure
      },
    }),
    (error) => error === failure,
    "A failed phase must propagate the original error without replacing its identity.",
  )

  assert.equal(records.at(-1).status, "FAILED", "A rejected operation must emit a FAILED transition.")
  assert.equal(records.at(-1).failureReason, "MARKET_WORK_DRAIN_FAILED", "A failed phase must retain the stable error code.")
  assert.equal(records.at(-1).failureCode, "MARKET_WORK_DRAIN_FAILED", "A failed phase must expose its stable machine-readable code.")
  assert.equal(records.at(-1).error, failure, "A failed phase transition must retain the original error object.")
})

test("keeps a timed-out operation tracked when its promise never settles", async () => {
  const records = []
  const pendingPhaseOperations = new Map()

  await assert.rejects(
    executePhaseOperation({
      ...createPhaseDependencies({
        pendingPhaseOperations,
        logPhase: (record) => records.push(record),
      }),
      phase: "JOURNAL_FLUSH",
      timeoutMs: 5,
      setTimeoutFn: ({ callback }) => {
        callback()
        return 7
      },
      operation: () => new Promise(() => {}),
    }),
    (error) => error.code === "SHUTDOWN_PHASE_TIMEOUT" && error.pendingOperation === true,
    "A timed-out operation must report uncertainty while its underlying promise remains pending.",
  )

  assert.equal(pendingPhaseOperations.has("JOURNAL_FLUSH"), true, "A timeout must not hide or clear the still-running operation.")
  assert.equal(records.at(-1).status, "TIMED_OUT", "The timeout transition must remain distinct from a settled failure.")
  assert.equal(records.at(-1).timeoutMs, 5, "A timed-out phase record must include its configured deadline.")
  assert.equal(records.at(-1).pendingOperationId, "JOURNAL_FLUSH", "A timeout record must identify the still-running operation.")
  assert.equal(records.at(-1).pendingOperation, true, "A timeout record must expose unresolved underlying work.")
  assert.equal(records.at(-1).pendingOperationStatus, "PENDING", "A timeout record must distinguish pending work from settled failure.")
  assert.equal(records.at(-1).startedAt, 10, "The timeout record must retain the operation start timestamp.")
  assert.equal(records.at(-1).endedAt, 10, "The timeout record must retain the timeout observation timestamp.")
})

test("logs a timed-out operation when its underlying promise eventually settles", async () => {
  const records = []
  const pendingPhaseOperations = new Map()
  let resolveOperation
  const underlyingOperation = new Promise((resolve) => {
    resolveOperation = resolve
  })

  await assert.rejects(
    executePhaseOperation({
      ...createPhaseDependencies({
        pendingPhaseOperations,
        logPhase: (record) => records.push(record),
      }),
      phase: "JOURNAL_FLUSH",
      timeoutMs: 5,
      setTimeoutFn: ({ callback }) => {
        callback()
        return 8
      },
      operation: () => underlyingOperation,
    }),
    (error) => error.code === "SHUTDOWN_PHASE_TIMEOUT",
    "A timeout must fail the phase even when its underlying operation may later settle.",
  )

  assert.equal(pendingPhaseOperations.has("JOURNAL_FLUSH"), true, "The timed-out operation must remain tracked before it settles.")
  await Promise.resolve()
  assert.equal(typeof resolveOperation, "function", "The underlying operation must have started before the test settles it.")
  resolveOperation({ ok: true })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(pendingPhaseOperations.has("JOURNAL_FLUSH"), false, "A late settlement must clear only the completed pending operation.")
  assert.equal(records.at(-1).status, "PENDING_OPERATION_SETTLED", "A late settlement must emit a distinct transition, not rewrite the timed-out phase as successful.")
  assert.equal(records.at(-1).timeoutMs, 5, "The late settlement record must retain the original timeout.")
  assert.equal(records.at(-1).pendingOperationId, "JOURNAL_FLUSH", "The late settlement record must identify the original operation.")
  assert.equal(records.at(-1).pendingOperation, false, "The late settlement record must confirm no underlying operation remains pending.")
  assert.equal(records.at(-1).pendingOperationStatus, "SETTLED", "The late settlement record must expose its settled status.")
  assert.equal(records.at(-1).startedAt, 10, "The late settlement record must retain the original operation start timestamp.")
  assert.equal(records.at(-1).endedAt, 10, "The late settlement record must include its settlement timestamp.")
})

test("preserves the original rejection when timed-out work later fails", async () => {
  const records = []
  const pendingPhaseOperations = new Map()
  const cause = new Error("underlying broker disconnect failure")
  const failure = Object.assign(new Error("broker disconnect failed", { cause }), {
    code: "BROKER_DISCONNECT_FAILED",
  })
  const { promise: underlyingOperation, reject: rejectOperation } = Promise.withResolvers()

  await assert.rejects(
    executePhaseOperation({
      ...createPhaseDependencies({
        pendingPhaseOperations,
        logPhase: (record) => records.push(record),
      }),
      phase: "BROKER_DISCONNECT",
      timeoutMs: 5,
      setTimeoutFn: ({ callback }) => {
        callback()
        return 9
      },
      operation: () => underlyingOperation,
    }),
    (error) => error.code === "SHUTDOWN_PHASE_TIMEOUT",
    "A timed-out operation must remain failed even if it later rejects.",
  )

  await Promise.resolve()
  rejectOperation(failure)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(pendingPhaseOperations.has("BROKER_DISCONNECT"), false, "A late rejection must clear its completed pending operation.")
  assert.equal(records.at(-1).status, "PENDING_OPERATION_SETTLED", "A late rejection must emit the distinct settlement transition.")
  assert.equal(records.at(-1).failureCode, "BROKER_DISCONNECT_FAILED", "A late rejection must retain its stable failure code.")
  assert.equal(records.at(-1).error, failure, "A late rejection must retain the original error.")
  assert.equal(records.at(-1).cause, cause, "A late rejection must retain the original cause.")
  assert.equal(records.at(-1).pendingOperationStatus, "SETTLED", "A late rejection must no longer be reported as pending.")
})

test("reports an existing phase operation as pending with its original timeout and identity", async () => {
  const records = []
  const pendingPhaseOperations = new Map([[
    "BROKER_DISCONNECT",
    {
      operationPromise: new Promise(() => {}),
      startedAt: 10,
      timeoutMs: 50,
    },
  ]])
  let operationStarted = false

  await assert.rejects(
    executePhaseOperation({
      ...createPhaseDependencies({
        pendingPhaseOperations,
        logPhase: (record) => records.push(record),
      }),
      now: () => 20,
      phase: "BROKER_DISCONNECT",
      operation: async () => {
        operationStarted = true
      },
    }),
    (error) => error.code === "SHUTDOWN_PHASE_STILL_RUNNING",
    "A duplicate phase attempt must fail while the original operation remains pending.",
  )

  assert.equal(operationStarted, false, "A pending operation must prevent a duplicate side effect.")
  assert.equal(records[0].status, "PENDING", "The existing operation must emit a PENDING transition.")
  assert.equal(records[0].startedAt, 10, "The pending record must retain the original operation start timestamp.")
  assert.equal(records[0].endedAt, 20, "The pending record must record when the duplicate attempt was rejected.")
  assert.equal(records[0].timeoutMs, 50, "The pending record must retain the original timeout.")
  assert.equal(records[0].pendingOperationId, "BROKER_DISCONNECT", "The pending record must identify the original operation.")
  assert.equal(records[0].pendingOperation, true, "The pending record must expose unresolved work.")
  assert.equal(records[0].pendingOperationStatus, "PENDING", "The pending record must not collapse into FAILED or TIMED_OUT.")
  assert.equal(records[0].failureCode, "SHUTDOWN_PHASE_STILL_RUNNING", "The pending record must use its stable error code.")
})


test("runs a phase without a timeout when the timeout is explicitly disabled", async () => {
  const records = []
  let timeoutScheduled = false
  const result = await executePhaseOperation({
    ...createPhaseDependencies({
      logPhase: (record) => records.push(record),
    }),
    phase: "JOURNAL_FLUSH",
    timeoutMs: null,
    setTimeoutFn: () => {
      timeoutScheduled = true
      throw new Error("A disabled timeout must not schedule a timer.")
    },
    operation: async () => ({
      ok: true,
      flushed: true,
    }),
  })

  assert.deepEqual(result, {
    ok: true,
    flushed: true,
  })
  assert.equal(timeoutScheduled, false, "A phase with timeoutMs=null must not schedule a timer.")
  assert.deepEqual(
    records.map(({ status }) => status),
    ["STARTED", "COMPLETED"],
  )
})

test("classifies structured and array phase failures without misclassifying successful or empty results", () => {
  assert.equal(isPhaseFailureResult({ ok: false }), true, "An explicit failed phase result must be classified as a failure.")
  assert.equal(isPhaseFailureResult([new Error("phase failure")]), true, "A non-empty array of phase outcomes must be classified as a failure.")
  assert.equal(isPhaseFailureResult({ ok: true }), false, "An explicit successful phase result must remain successful.")
  assert.equal(isPhaseFailureResult([]), false, "An empty array must not be classified as a phase failure.")
  assert.equal(isPhaseFailureResult(null), false, "A missing phase result must not be classified as an explicit failure.")
})
