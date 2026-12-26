import {
  createJsonDigest,
  createReplayBlockDiagnostic,
  createScenarioIdentity,
  normalizeExecutionPayload,
  normalizeReplayProvenance,
} from "./replay-provenance.js"
import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import {
  createBlockedRecord,
  createRecord,
  notify,
  snapshot,
  transitionRun,
} from "./run-records.js"
import {
  createWaiter,
  pruneHistory,
  resolveWaiter,
  retryUnconfirmedCleanup,
  scheduleQueuedRuns,
  startExecution,
} from "./execution-lifecycle.js"
import {
  SCENARIO_RUN_STATUS,
  TERMINAL_SCENARIO_RUN_STATUSES,
} from "../../domain/scenario-runner/run-status.js"

const TERMINAL = new Set(TERMINAL_SCENARIO_RUN_STATUSES)



function createInputValidationError({ errors }) {
  const message = errors.length > 0
    ? errors.join("\n")
    : "Scenario input does not satisfy the registered schema."
  return Object.assign(new Error(message), {
    status: 400,
    code: "SCENARIO_RUNNER_INPUT_INVALID",
  })
}

function createCapacityError() {
  return Object.assign(
    new Error("Scenario Runner history capacity is occupied by active executions."),
    {
      status: 429,
      code: "SCENARIO_RUNNER_CAPACITY_REACHED",
    },
  )
}

function registerUnsupportedRun({
  context,
  runId,
  strategyId,
  scenarioId,
  diagnostic = "No registered strategy adapter is available for this run.",
  replayOfRunId = null,
  input = null,
  execution = null,
}) {
  const record = createBlockedRecord({
    runId,
    strategyId,
    scenarioId,
    diagnostic,
    now: context.now,
    sourceRevision: context.sourceRevision,
    replayOfRunId,
    input,
    execution,
    replayProvenance: context.replayProvenance,
  })
  context.records.set(runId, record)
  notify({
    record,
    onUpdate: context.onUpdate,
  })
  return snapshot({ record })
}

function enqueueRun({ context, record, runId }) {
  if (context.queue.length >= context.maxQueuedRuns) {
    delete record.executionInput
    transitionRun({
      record,
      status: SCENARIO_RUN_STATUS.BLOCKED,
      now: context.now,
      onUpdate: context.onUpdate,
      diagnostic: "Scenario queue capacity is full. Retry after an execution completes.",
    })
    return snapshot({ record })
  }
  context.queue.push(runId)
  context.waiters.set(runId, createWaiter())
  transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.QUEUED,
    now: context.now,
    onUpdate: context.onUpdate,
  })
  return snapshot({ record })
}

function validateSubmission({ submission }) {
  const { strategyId, scenarioId, input = null } = submission ?? {}
  const execution = normalizeExecutionPayload({
    execution: submission?.execution,
  })
  if (typeof strategyId !== "string" || !strategyId.trim() ||
      typeof scenarioId !== "string" || !scenarioId.trim()) {
    throw Object.assign(
      new TypeError("Scenario Runner submission requires strategy and scenario IDs"),
      {
        status: 400,
        code: "SCENARIO_RUNNER_SUBMISSION_INVALID",
      },
    )
  }
  return {
    strategyId: normalizeStrategyId({ strategyId }),
    scenarioId,
    input,
    execution,
  }
}

function resolveExecutableAdapter({ context, strategyId, scenarioId }) {
  const adapter = context.adapters.get(strategyId)
  const executable = context.canExecuteScenario({
    strategyId,
    scenarioId,
  }) === true
  return {
    adapter,
    executable,
  }
}

function registerUnexecutableSubmission({ context, runId, strategyId, scenarioId, adapter, replayOfRunId = null, input = null, execution = null }) {
  if (!pruneHistory({ context })) {
    throw createCapacityError()
  }
  const diagnostic = adapter
    ? "The registered strategy adapter cannot execute this scenario because it is not marked executable."
    : undefined
  return registerUnsupportedRun({
    context,
    runId,
    strategyId,
    scenarioId,
    ...(diagnostic ? { diagnostic } : {}),
    replayOfRunId,
    input,
    execution,
  })
}

function createAcceptedRun({ context, runId, strategyId, scenarioId, input, execution = null, replayOfRunId = null }) {
  if (!pruneHistory({ context })) {
    throw createCapacityError()
  }
  const record = createRecord({
    runId,
    strategyId,
    scenarioId,
    input,
    execution,
    now: context.now,
    sourceRevision: context.sourceRevision,
    replayOfRunId,
    replayProvenance: context.replayProvenance,
  })
  context.records.set(runId, record)
  notify({
    record,
    onUpdate: context.onUpdate,
  })
  return record
}

function scheduleAcceptedRun({ context, record, adapter }) {
  if (context.executions.size >= context.maxConcurrentRuns) {
    return enqueueRun({
      context,
      record,
      runId: record.runId,
    })
  }
  return startExecution({
    context,
    record,
    adapter,
  })
}

function submitRun({ context, submission, replayOfRunId = null }) {
  const { strategyId, scenarioId, input, execution } = validateSubmission({ submission })
  const runId = context.createRunId()
  if (context.records.has(runId)) {
    throw new Error("Scenario Runner duplicate run ID")
  }
  const { adapter, executable } = resolveExecutableAdapter({
    context,
    strategyId,
    scenarioId,
  })
  if (!adapter || !executable) {
    return registerUnexecutableSubmission({
      context,
      runId,
      strategyId,
      scenarioId,
      adapter,
      replayOfRunId,
      input,
      execution,
    })
  }
  const validation = context.validateScenarioInput({
    strategyId,
    scenarioId,
    input,
  })
  if (validation?.valid !== true) {
    throw createInputValidationError({
      errors: Array.isArray(validation?.errors) ? validation.errors : [],
    })
  }
  const record = createAcceptedRun({
    context,
    runId,
    strategyId,
    scenarioId,
    input,
    execution,
    replayOfRunId,
    replayProvenance: context.replayProvenance,
  })
  return scheduleAcceptedRun({
    context,
    record,
    adapter,
  })
}


function createBlockedReplay({ context, original, diagnostic }) {
  if (!pruneHistory({ context })) {
    throw createCapacityError()
  }
  const runId = context.createRunId()
  if (context.records.has(runId)) {
    throw new Error("Scenario Runner duplicate run ID")
  }
  const record = createBlockedRecord({
    runId,
    strategyId: original.strategyId,
    scenarioId: original.scenarioId,
    diagnostic,
    now: context.now,
    sourceRevision: context.sourceRevision,
    replayOfRunId: original.runId,
    input: original.replayInput ?? original.input,
    execution: original.replayExecution ?? original.execution ?? null,
    replayProvenance: context.replayProvenance,
  })
  context.records.set(runId, record)
  notify({
    record,
    onUpdate: context.onUpdate,
  })
  return snapshot({ record })
}

function replayRun({ context, runId }) {
  const original = context.records.get(runId)
  if (!original) {
    throw new Error("Scenario Runner original run does not exist")
  }
  if (!TERMINAL.has(original.status)) {
    throw new Error("Scenario Runner can replay only a terminal run")
  }
  if (original.status === SCENARIO_RUN_STATUS.BLOCKED) {
    return createBlockedReplay({
      context,
      original,
      diagnostic: "Exact replay is blocked because the original run never executed.",
    })
  }
  if (!original.sourceRevision || !context.sourceRevision) {
    return createBlockedReplay({
      context,
      original,
      diagnostic: "Exact replay is blocked because the original or active runtime source revision is unknown.",
    })
  }
  if (original.sourceRevision !== context.sourceRevision) {
    return createBlockedReplay({
      context,
      original,
      diagnostic: "Exact replay is blocked because the original source revision does not match the active runtime revision.",
    })
  }
  const provenanceDiagnostic = createReplayBlockDiagnostic({
    original,
    context,
  })
  if (provenanceDiagnostic) {
    return createBlockedReplay({
      context,
      original,
      diagnostic: provenanceDiagnostic,
    })
  }
  return submitRun({
    context,
    replayOfRunId: original.runId,
    submission: {
      strategyId: original.strategyId,
      scenarioId: original.scenarioId,
      input: structuredClone(original.replayInput),
    },
  })
}

function cancelQueuedRun({ context, record, runId }) {
  context.queue = context.queue.filter((queuedId) => queuedId !== runId)
  delete record.executionInput
  transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.CANCELLED,
    now: context.now,
    onUpdate: context.onUpdate,
  })
  resolveWaiter({
    context,
    runId,
    record,
  })
  return true
}

function cancelRun({ context, runId }) {
  const record = context.records.get(runId)
  if (!record) {
    return false
  }
  const execution = context.executions.get(runId)
  if (TERMINAL.has(record.status)) {
    if (execution?.cleanupUnconfirmed) {
      return retryUnconfirmedCleanup({
        context,
        record,
        runId,
        execution,
      })
    }
    return false
  }
  if (record.status === SCENARIO_RUN_STATUS.QUEUED) {
    return cancelQueuedRun({
      context,
      record,
      runId,
    })
  }
  if (!execution) {
    return false
  }
  if (record.status === SCENARIO_RUN_STATUS.CANCELLING) {
    return true
  }
  transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.CANCELLING,
    now: context.now,
    onUpdate: context.onUpdate,
  })
  execution.controller.abort()
  return true
}

function getRun({ context, runId }) {
  const record = context.records.get(runId)
  return record ? snapshot({ record }) : null
}

function listRuns({ context }) {
  return Object.freeze([...context.records.values()]
    .map((record) => snapshot({ record }))
    .sort((...sortArguments) => {
      const [left, right] = sortArguments
      return right.createdAt.localeCompare(left.createdAt)
    }))
}

async function waitForRun({ context, runId }) {
  const record = context.records.get(runId)
  if (!record) {
    throw new Error("Scenario Runner run does not exist")
  }
  if (TERMINAL.has(record.status)) {
    return snapshot({ record })
  }
  const waiter = context.waiters.get(runId)
  if (waiter) {
    return waiter.promise
  }
  const execution = context.executions.get(runId)
  if (!execution?.completion) {
    throw new Error("Scenario Runner run has no active execution")
  }
  return execution.completion
}

async function closeRunner({ context }) {
  const queuedRunIds = [...context.queue]
  for (const runId of queuedRunIds) {
    cancelRun({
      context,
      runId,
    })
  }
  const activeRunIds = [...context.executions.keys()]
  await Promise.all(activeRunIds.map((runId) => cancelRun({
    context,
    runId,
  })))
  await Promise.all(activeRunIds.map((runId) => waitForRun({
    context,
    runId,
  }).catch(() => null)))
  const unresolvedRunIds = [...context.executions.keys()]
  if (unresolvedRunIds.length > 0) {
    throw new Error(`Scenario Runner shutdown failed because worker cleanup could not be confirmed for run(s): ${unresolvedRunIds.join(", ")}`)
  }
}

function validateRunnerConfiguration({ adapters, canExecuteScenario, validateScenarioInput, maxStoredRuns, maxConcurrentRuns, maxQueuedRuns, timeoutMs }) {
  if (!Array.isArray(adapters) || adapters.some((adapter) =>
    !adapter || typeof adapter.strategyId !== "string" ||
    typeof adapter.execute !== "function" || typeof adapter.cancel !== "function")) {
    throw new TypeError("Scenario Runner requires valid strategy adapters")
  }
  if (typeof canExecuteScenario !== "function") {
    throw new TypeError("Scenario Runner requires a scenario executability policy")
  }
  if (typeof validateScenarioInput !== "function") {
    throw new TypeError("Scenario Runner requires a scenario input validation policy")
  }
  if (!Number.isSafeInteger(maxConcurrentRuns) || maxConcurrentRuns < 1) {
    throw new RangeError("Scenario Runner concurrency limit must be a positive integer")
  }
  if (!Number.isSafeInteger(maxQueuedRuns) || maxQueuedRuns < 0) {
    throw new RangeError("Scenario Runner queue limit must be a non-negative integer")
  }
  if (!Number.isSafeInteger(maxStoredRuns) || maxStoredRuns < 1) {
    throw new RangeError("Scenario Runner history limit must be a positive integer")
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("Scenario Runner timeout must be positive")
  }
}

function createAdapterMap({ adapters }) {
  const adapterMap = new Map()
  for (const adapter of adapters) {
    const strategyId = normalizeStrategyId({ strategyId: adapter.strategyId })
    if (adapterMap.has(strategyId)) {
      throw new Error(`Scenario Runner has a duplicate strategy adapter: ${strategyId}`)
    }
    adapterMap.set(strategyId, Object.freeze({
      ...adapter,
      strategyId,
    }))
  }
  return adapterMap
}

function createRunnerContext({
  adapters,
  createRunId,
  now,
  timeoutMs,
  maxStoredRuns,
  maxConcurrentRuns,
  maxQueuedRuns,
  canExecuteScenario,
  validateScenarioInput,
  onUpdate,
  sourceRevision,
  replayProvenance,
}) {
  validateRunnerConfiguration({
    adapters,
    canExecuteScenario,
    validateScenarioInput,
    maxStoredRuns,
    maxConcurrentRuns,
    maxQueuedRuns,
    timeoutMs,
  })
  return {
    adapters: createAdapterMap({ adapters }),
    sourceRevision,
    replayProvenance: normalizeReplayProvenance({
      replayProvenance,
      sourceRevision,
    }),
    canExecuteScenario,
    validateScenarioInput,
    records: new Map(),
    executions: new Map(),
    queue: [],
    waiters: new Map(),
    createRunId,
    now,
    timeoutMs,
    maxStoredRuns,
    maxConcurrentRuns,
    maxQueuedRuns,
    onUpdate,
  }
}

function normalizeSourceRevision({ sourceRevision }) {
  if (sourceRevision === null || sourceRevision === undefined) {
    return null
  }
  if (typeof sourceRevision !== "string" ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sourceRevision)) {
    throw new TypeError("Scenario Runner source revision must be a full Git commit SHA")
  }
  return sourceRevision.toLowerCase()
}

function createScenarioRunnerApi({ context }) {
  return Object.freeze({
    submit: (submission) => submitRun({
      context,
      submission,
    }),
    cancel: (runId) => cancelRun({
      context,
      runId,
    }),
    getRun: (runId) => getRun({
      context,
      runId,
    }),
    listRuns: () => listRuns({ context }),
    waitForRun: (runId) => waitForRun({
      context,
      runId,
    }),
    replay: (runId) => replayRun({
      context,
      runId,
    }),
    close: () => closeRunner({
      context,
    }),
  })
}

export function createScenarioRunner(options = {}) {
  const {
    adapters = [],
    createRunId = () => crypto.randomUUID(),
    now = () => new Date().toISOString(),
    timeoutMs = 30_000,
    maxStoredRuns = 100,
    maxConcurrentRuns = 2,
    maxQueuedRuns = 10,
    canExecuteScenario = () => true,
    validateScenarioInput = () => ({
      valid: true,
      errors: [],
    }),
    onUpdate,
    sourceRevision,
    replayProvenance,
  } = options
  const context = createRunnerContext({
    adapters,
    createRunId,
    now,
    timeoutMs,
    maxStoredRuns,
    maxConcurrentRuns,
    maxQueuedRuns,
    canExecuteScenario,
    validateScenarioInput,
    onUpdate,
    sourceRevision: normalizeSourceRevision({
      sourceRevision: sourceRevision ?? replayProvenance?.identity?.sourceCommitSha,
    }),
    replayProvenance,
  })
  return createScenarioRunnerApi({ context })
}
