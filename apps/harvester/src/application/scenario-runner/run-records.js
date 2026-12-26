import { redactScenarioEvidence } from "./redact-scenario-evidence.js"
import {
  createJsonDigest,
  createScenarioIdentity,
} from "./replay-provenance.js"
import {
  SCENARIO_RUN_STATUS,
  TERMINAL_SCENARIO_RUN_STATUSES,
} from "../../domain/scenario-runner/run-status.js"

const TERMINAL = new Set(TERMINAL_SCENARIO_RUN_STATUSES)

function deepFreeze({ value }) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze({ value: child })
    }
    Object.freeze(value)
  }
  return value
}

export function snapshot({ record }) {
  return deepFreeze({
    value: {
      ...record,
      input: record.input === undefined ? undefined : structuredClone(record.input),
      execution: record.execution === undefined ? undefined : structuredClone(record.execution),
      output: record.output === null ? null : structuredClone(record.output),
      diagnostics: [...record.diagnostics],
      transitions: record.transitions.map((transitionItem) => ({ ...transitionItem })),
    },
  })
}

export function notify({ record, onUpdate }) {
  if (typeof onUpdate !== "function") {
    return
  }
  try {
    onUpdate(snapshot({ record }))
  } catch {
    // Notifications cannot alter run lifecycle.
  }
}

export function transitionRun({ record, status, now, diagnostic, onUpdate }) {
  if (TERMINAL.has(record.status)) {
    return false
  }
  const timestamp = now()
  record.status = status
  record.updatedAt = timestamp
  record.transitions.push({
    status,
    at: timestamp,
  })
  if (diagnostic) {
    record.diagnostics.push(redactScenarioEvidence(diagnostic))
  }
  if (status === SCENARIO_RUN_STATUS.RUNNING) {
    record.startedAt = timestamp
  }
  if (TERMINAL.has(status)) {
    record.completedAt = timestamp
  }
  notify({
    record,
    onUpdate,
  })
  return true
}

export function createBlockedRecord({
  runId,
  strategyId,
  scenarioId,
  diagnostic,
  now,
  sourceRevision = null,
  replayOfRunId = null,
  input = null,
  execution = null,
  replayProvenance = null,
}) {
  const timestamp = now()
  return {
    runId,
    strategyId,
    scenarioId,
    scenarioIdentity: createScenarioIdentity({
      strategyId,
      scenarioId,
    }),
    inputSha256: createJsonDigest(input),
    executionSha256: createJsonDigest(execution),
    execution: redactScenarioEvidence(execution),
    replayProvenance: replayProvenance === null ? null : structuredClone(replayProvenance),
    sourceRevision,
    replayOfRunId,
    status: SCENARIO_RUN_STATUS.BLOCKED,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: null,
    completedAt: timestamp,
    input: redactScenarioEvidence(input),
    output: null,
    diagnostics: [redactScenarioEvidence(diagnostic)],
    transitions: [{
      status: SCENARIO_RUN_STATUS.BLOCKED,
      at: timestamp,
    }],
  }
}

function defineRunPayload({ record, key, value, mutable }) {
  Object.defineProperty(record, key, {
    value: value === null ? null : structuredClone(value),
    configurable: mutable,
    writable: mutable,
  })
}

function createAcceptedRunRecordData({
  runId,
  strategyId,
  scenarioId,
  input,
  execution,
  timestamp,
  sourceRevision,
  replayOfRunId,
  replayProvenance,
}) {
  return {
    runId,
    strategyId,
    scenarioId,
    scenarioIdentity: createScenarioIdentity({
      strategyId,
      scenarioId,
    }),
    inputSha256: createJsonDigest(input),
    executionSha256: createJsonDigest(execution),
    execution: redactScenarioEvidence(execution),
    replayProvenance: structuredClone(replayProvenance),
    sourceRevision,
    replayOfRunId,
    status: SCENARIO_RUN_STATUS.ACCEPTED,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: null,
    completedAt: null,
    input: redactScenarioEvidence(input),
    output: null,
    diagnostics: [],
    transitions: [{
      status: SCENARIO_RUN_STATUS.ACCEPTED,
      at: timestamp,
    }],
  }
}

export function createRecord({
  runId,
  strategyId,
  scenarioId,
  input,
  execution = null,
  now,
  sourceRevision,
  replayOfRunId = null,
  replayProvenance,
}) {
  const record = createAcceptedRunRecordData({
    runId,
    strategyId,
    scenarioId,
    input,
    execution,
    timestamp: now(),
    sourceRevision,
    replayOfRunId,
    replayProvenance,
  })
  defineRunPayload({
    record,
    key: "executionInput",
    value: input,
    mutable: true,
  })
  defineRunPayload({
    record,
    key: "replayInput",
    value: input,
    mutable: false,
  })
  defineRunPayload({
    record,
    key: "executionPayload",
    value: execution,
    mutable: true,
  })
  defineRunPayload({
    record,
    key: "replayExecution",
    value: execution,
    mutable: false,
  })
  return record
}
