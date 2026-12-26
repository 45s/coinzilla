import { redactScenarioEvidence } from "./redact-scenario-evidence.js"
import {
  notify,
  resolveWaiter,
  snapshot,
  transitionRun,
} from "./run-records.js"
import {
  SCENARIO_RUN_STATUS,
  TERMINAL_SCENARIO_RUN_STATUSES,
} from "../../domain/scenario-runner/run-status.js"

const TERMINAL = new Set(TERMINAL_SCENARIO_RUN_STATUSES)

function createExecutionRace({ adapter, record, controller, timeoutMs, onStarted }) {
  let timer
  const executionInput = structuredClone(record.executionInput ?? record.input)
  const graphExecution = structuredClone(record.executionPayload ?? record.execution)
  const execution = Promise.resolve().then(() => adapter.execute({
    runId: record.runId,
    strategyId: record.strategyId,
    scenarioId: record.scenarioId,
    input: executionInput,
    execution: graphExecution,
    signal: controller.signal,
    onStarted,
  }))
  const executionResult = execution.then(
    (output) => ({
      kind: "output",
      output,
    }),
    (error) => ({
      kind: "error",
      error,
    }),
  )
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs)
  })
  return {
    promise: Promise.race([
      executionResult,
      timeout,
    ]).finally(() => clearTimeout(timer)),
  }
}

export function pruneHistory({ context }) {
  while (context.records.size >= context.maxStoredRuns) {
    const oldestTerminal = [...context.records.entries()].find(([runId, record]) =>
      TERMINAL.has(record.status) && !context.executions.has(runId))
    if (!oldestTerminal) {
      return false
    }
    context.records.delete(oldestTerminal[0])
  }
  return true
}

export function createWaiter() {
  let resolve
  const promise = new Promise((complete) => {
    resolve = complete
  })
  return {
    promise,
    resolve,
  }
}

export function resolveWaiter({ context, runId, record }) {
  const waiter = context.waiters.get(runId)
  if (!waiter) {
    return
  }
  context.waiters.delete(runId)
  waiter.resolve(snapshot({ record }))
}

export function scheduleQueuedRuns({ context }) {
  while (context.queue.length && context.executions.size < context.maxConcurrentRuns) {
    const runId = context.queue.shift()
    const record = context.records.get(runId)
    if (!record || record.status !== SCENARIO_RUN_STATUS.QUEUED) {
      continue
    }
    const adapter = context.adapters.get(record.strategyId)
    if (!adapter) {
      delete record.executionInput
    delete record.executionPayload
      transitionRun({
        record,
        status: SCENARIO_RUN_STATUS.BLOCKED,
        now: context.now,
        onUpdate: context.onUpdate,
        diagnostic: "Queued strategy adapter is no longer available.",
      })
      resolveWaiter({
        context,
        runId,
        record,
      })
      continue
    }
    startExecution({
      context,
      record,
      adapter,
    })
  }
}


function createExecutionErrorDiagnostic({ error }) {
  const message = error instanceof Error ? error.message : "Scenario execution failed."
  const details = [
    typeof error?.name === "string" && error.name !== "Error" ? error.name : null,
    typeof error?.code === "string" && error.code.trim() ? `code=${error.code}` : null,
    typeof error?.operation === "string" && error.operation.trim() ? `operation=${error.operation}` : null,
  ].filter(Boolean)
  return details.length > 0
    ? `${details.join(" ")}: ${message}`
    : message
}

function createCleanupFailureDiagnostic({ error, cancellationRequested, timedOut = false }) {
  const cleanupMessage = error instanceof Error ? error.message : "Unknown cleanup error."
  let reason = "Scenario execution failed"
  if (cancellationRequested) {
    reason = "Scenario cancellation was requested"
  } else if (timedOut) {
    reason = "Scenario execution exceeded its time limit"
  }
  return `${reason}; worker cleanup could not be confirmed: ${cleanupMessage}`
}

function finishUnconfirmedCleanup({ context, record, error, cancellationRequested, timedOut = false, status }) {
  transitionRun({
    record,
    status,
    now: context.now,
    onUpdate: context.onUpdate,
    diagnostic: createCleanupFailureDiagnostic({
      error,
      cancellationRequested,
      timedOut,
    }),
  })
  const execution = context.executions.get(record.runId)
  if (execution) {
    execution.cleanupUnconfirmed = true
  }
  resolveWaiter({
    context,
    runId: record.runId,
    record,
  })
  // Keep the execution slot occupied until worker termination is confirmed.
  return snapshot({ record })
}

export async function retryUnconfirmedCleanup({ context, record, runId, execution }) {
  try {
    const cleanupConfirmed = await execution.adapter.cancel({
      runId,
      reason: "cleanup-retry",
    })
    if (cleanupConfirmed !== true) {
      throw new Error("The adapter did not confirm worker termination.")
    }
  } catch (error) {
    record.diagnostics.push(redactScenarioEvidence(
      `Worker cleanup retry failed: ${error instanceof Error ? error.message : "Unknown cleanup error."}`,
    ))
    record.updatedAt = context.now()
    notify({
      record,
      onUpdate: context.onUpdate,
    })
    return false
  }
  context.executions.delete(runId)
  record.diagnostics.push("Worker cleanup was confirmed by a retry.")
  record.updatedAt = context.now()
  notify({
    record,
    onUpdate: context.onUpdate,
  })
  scheduleQueuedRuns({ context })
  return true
}

async function finishTimedOutExecution({ context, record, adapter }) {
  const cancellationRequested = record.status === SCENARIO_RUN_STATUS.CANCELLING
  context.executions.get(record.runId)?.controller.abort()
  try {
    const cleanupConfirmed = await adapter.cancel({
      runId: record.runId,
      reason: cancellationRequested ? "cancelled" : "timeout",
    })
    if (cleanupConfirmed !== true) {
      throw new Error("The adapter did not confirm worker termination.")
    }
  } catch (error) {
    return finishUnconfirmedCleanup({
      context,
      record,
      error,
      cancellationRequested,
      timedOut: !cancellationRequested,
      status: cancellationRequested
        ? SCENARIO_RUN_STATUS.FAILED
        : SCENARIO_RUN_STATUS.TIMED_OUT,
    })
  }
  transitionRun({
    record,
    status: cancellationRequested
      ? SCENARIO_RUN_STATUS.CANCELLED
      : SCENARIO_RUN_STATUS.TIMED_OUT,
    now: context.now,
    onUpdate: context.onUpdate,
    ...(cancellationRequested ? {} : {
      diagnostic: "Scenario execution exceeded its time limit.",
    }),
  })
  return null
}

function failUnstartedExecution({ context, record }) {
  transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.FAILED,
    now: context.now,
    onUpdate: context.onUpdate,
    diagnostic: "Strategy adapter completed without confirming isolated worker readiness.",
  })
}

function finishExecutionResult({ context, record, result }) {
  if (record.status === SCENARIO_RUN_STATUS.CANCELLING || result.kind === "cancelled") {
    transitionRun({
      record,
      status: SCENARIO_RUN_STATUS.CANCELLED,
      now: context.now,
      onUpdate: context.onUpdate,
    })
  } else if (result.kind === "error") {
    transitionRun({
      record,
      status: SCENARIO_RUN_STATUS.FAILED,
      now: context.now,
      onUpdate: context.onUpdate,
      diagnostic: createExecutionErrorDiagnostic({
        error: result.error,
      }),
    })
  } else if (record.status === SCENARIO_RUN_STATUS.STARTING) {
    failUnstartedExecution({
      context,
      record,
    })
  } else if (!result.output || typeof result.output !== "object") {
    transitionRun({
      record,
      status: SCENARIO_RUN_STATUS.FAILED,
      now: context.now,
      onUpdate: context.onUpdate,
      diagnostic: "Strategy adapter returned an invalid result object.",
    })
  } else {
    record.output = redactScenarioEvidence(result.output)
    transitionRun({
      record,
      status: SCENARIO_RUN_STATUS.COMPLETED,
      now: context.now,
      onUpdate: context.onUpdate,
    })
  }
}

async function finishExecution({ context, record, adapter, result }) {
  if (result.kind === "timeout") {
    const cleanupFailure = await finishTimedOutExecution({
      context,
      record,
      adapter,
    })
    if (cleanupFailure) {
      return cleanupFailure
    }
  } else if (result.kind === "error" && result.error?.cleanupConfirmed === false) {
    return finishUnconfirmedCleanup({
      context,
      record,
      error: result.error,
      cancellationRequested: record.status === SCENARIO_RUN_STATUS.CANCELLING,
      status: SCENARIO_RUN_STATUS.FAILED,
    })
  } else {
    finishExecutionResult({
      context,
      record,
      result,
    })
  }
  context.executions.delete(record.runId)
  resolveWaiter({
    context,
    runId: record.runId,
    record,
  })
  scheduleQueuedRuns({ context })
  return snapshot({ record })
}


export function startExecution({ context, record, adapter }) {
  const controller = new AbortController()
  context.executions.set(record.runId, {
    controller,
    adapter,
  })
  const race = createExecutionRace({
    adapter,
    record,
    controller,
    timeoutMs: context.timeoutMs,
    onStarted: () => {
      if (record.status === SCENARIO_RUN_STATUS.STARTING && !controller.signal.aborted) {
        transitionRun({
          record,
          status: SCENARIO_RUN_STATUS.RUNNING,
          now: context.now,
          onUpdate: context.onUpdate,
        })
      }
    },
  })
  delete record.executionInput
  transitionRun({
    record,
    status: SCENARIO_RUN_STATUS.STARTING,
    now: context.now,
    onUpdate: context.onUpdate,
  })
  const completion = race.promise.then((result) => finishExecution({
    context,
    record,
    adapter,
    result,
  }))
  context.executions.get(record.runId).completion = completion
  return snapshot({ record })
}

