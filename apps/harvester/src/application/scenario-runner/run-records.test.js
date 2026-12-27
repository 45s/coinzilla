import test from "node:test"
import assert from "node:assert/strict"
import {
  createBlockedRecord,
  createRecord,
  snapshot,
  transitionRun,
} from "./run-records.js"
import { SCENARIO_RUN_STATUS } from "../../domain/scenario-runner/run-status.js"

function createNow() {
  let timestamp = 100
  return () => ++timestamp
}

test("accepted run records preserve immutable replay payloads and mutable execution copies", () => {
  const input = { value: 1 }
  const execution = {
    nodes: [{ id: "buy" }],
  }
  const record = createRecord({
    runId: "run-1",
    strategyId: "conservative",
    scenarioId: "buy",
    input,
    execution,
    now: createNow(),
    sourceRevision: "abc123",
    replayProvenance: {
      verified: false,
      missing: ["unverified"],
    },
  })

  assert.equal(record.status, SCENARIO_RUN_STATUS.ACCEPTED)
  assert.notEqual(record.executionInput, input)
  assert.notEqual(record.replayInput, input)
  assert.equal(
    Object.getOwnPropertyDescriptor(record, "replayInput").writable,
    false,
  )
  assert.equal(
    Object.getOwnPropertyDescriptor(record, "executionInput").writable,
    true,
  )
  assert.equal(record.inputSha256.length, 64)
  assert.equal(record.executionSha256.length, 64)
})

test("blocked run records are terminal and retain a redacted diagnostic", () => {
  const record = createBlockedRecord({
    runId: "run-blocked",
    strategyId: "conservative",
    scenarioId: "buy",
    diagnostic: "Scenario was blocked.",
    now: createNow(),
    input: { value: 1 },
  })

  assert.equal(record.status, SCENARIO_RUN_STATUS.BLOCKED)
  assert.equal(record.completedAt, record.createdAt)
  assert.deepEqual(
    record.transitions.map(({ status }) => status),
    [SCENARIO_RUN_STATUS.BLOCKED],
  )
})

test("run transitions preserve terminal immutability and notify with frozen snapshots", () => {
  const now = createNow()
  const blocked = createBlockedRecord({
    runId: "run-transition",
    strategyId: "conservative",
    scenarioId: "buy",
    diagnostic: "blocked",
    now,
  })
  const record = {
    ...blocked,
    status: SCENARIO_RUN_STATUS.ACCEPTED,
    diagnostics: [],
    transitions: [],
  }
  let update

  const changed = transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.RUNNING,
    now,
    onUpdate: (value) => {
      update = value
    },
  })

  assert.equal(changed, true)
  assert.equal(update.status, SCENARIO_RUN_STATUS.RUNNING)
  assert.equal(Object.isFrozen(update), true)

  const terminal = {
    ...blocked,
    status: SCENARIO_RUN_STATUS.COMPLETED,
    diagnostics: [],
    transitions: [],
  }
  assert.equal(
    transitionRun({
      record: terminal,
      status: SCENARIO_RUN_STATUS.FAILED,
      now,
    }),
    false,
  )
  assert.equal(terminal.status, SCENARIO_RUN_STATUS.COMPLETED)
})

test("run snapshots are deeply frozen copies and do not expose mutable record arrays", () => {
  const record = {
    runId: "run-snapshot",
    status: SCENARIO_RUN_STATUS.ACCEPTED,
    input: {
      nested: { value: 1 },
    },
    execution: null,
    output: null,
    diagnostics: ["ready"],
    transitions: [{
      status: "ACCEPTED",
      at: 1,
    }],
  }
  const result = snapshot({ record })

  assert.equal(Object.isFrozen(result.input.nested), true)
  assert.notEqual(result.diagnostics, record.diagnostics)
  assert.notEqual(result.transitions, record.transitions)
  assert.equal(Object.isFrozen(record.input.nested), false)
})
