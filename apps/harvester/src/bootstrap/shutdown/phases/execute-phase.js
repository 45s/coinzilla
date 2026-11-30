import {
  createPendingPhaseError,
  createPhaseTimeout,
  getPhaseErrorStatus,
} from "./phase-timeout.js"
import { trackPendingPhaseOperation } from "./track-pending-operation.js"

function getSafeFailureReason(error) {
  const failure = error instanceof AggregateError && error.errors.length === 1
    ? error.errors[0]
    : error
  return failure?.recoveryFailure?.stage ??
    (typeof failure?.code === "string" ? failure.code : null) ??
    "SHUTDOWN_PHASE_FAILED"
}
function isPhaseFailureResult(result) {
  return result?.ok === false || (Array.isArray(result) && result.length > 0)
}
function getPhaseFailureReason(result) {
  const firstError = result?.errors?.[0]
  const candidates = [
    result?.failure?.stage,
    result?.data?.findings?.[0]?.reason,
    firstError?.recoveryFailure?.stage,
    firstError?.code,
    firstError?.name,
  ]
  return candidates.find((candidate) => typeof candidate === "string" && candidate.length > 0) ??
    "PHASE_RESULT_FAILED"
}
function getFirstPhaseFailureCandidate(result) {
  if (Array.isArray(result)) {
    return result[0]
  }
  return result?.errors?.[0]
}
function unwrapPhaseFailureCandidate(candidate) {
  if (candidate?.status === "rejected") {
    return candidate.reason
  }
  if (candidate?.status === "fulfilled") {
    return candidate.value?.errors?.[0] ?? null
  }
  return candidate
}
function getPhaseFailureError(result) {
  const candidate = unwrapPhaseFailureCandidate(getFirstPhaseFailureCandidate(result))
  return candidate ?? result?.failure?.error ?? result?.failure?.cause ?? null
}
function createPhaseOperationPromise({ operation, controller } = {}) {
  return Promise.resolve()
    .then(() => operation({ signal: controller.signal }))
    .then(
      (value) => ({
        status: "fulfilled",
        value,
      }),
      (reason) => ({
        status: "rejected",
        reason,
      }),
    )
}
function resolvePhaseOutcome({
  outcome,
  timeoutError,
  isFailure,
  phase,
  startedAt,
  now,
  logPhase,
  timeoutMs,
  pendingPhaseOperations,
  operationPromise,
} = {}) {
  if (timeoutError) {
    throw timeoutError
  }
  if (outcome.status === "timed_out") {
    throw outcome.error
  }
  if (outcome.status === "rejected") {
    throw outcome.reason
  }
  const endedAt = now()
  const pendingOperation = pendingPhaseOperations.get(phase)?.operationPromise === operationPromise
  const failed = isFailure(outcome.value)
  const failureReason = failed ? getPhaseFailureReason(outcome.value) : undefined
  const failureError = failed ? getPhaseFailureError(outcome.value) : undefined
  logPhase({
    phase,
    status: failed ? "FAILED" : "COMPLETED",
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt - startedAt),
    timeoutMs,
    pendingOperationId: phase,
    pendingOperation,
    pendingOperationStatus: pendingOperation ? "PENDING" : "SETTLED",
    ...(failureReason ? {
      failureCode: failureReason,
      failureReason,
    } : {}),
    ...(failureError ? {
      error: failureError,
      ...(failureError.cause ? { cause: failureError.cause } : {}),
    } : {}),
  })
  return outcome.value
}
function assertNoPendingPhaseOperation({ pendingPhaseOperations, phase, now, logPhase } = {}) {
  const existing = pendingPhaseOperations.get(phase)
  if (!existing) {
    return
  }
  const endedAt = now()
  const error = createPendingPhaseError({
    phase,
    pending: existing,
    now: () => endedAt,
  })
  logPhase({
    phase,
    status: "PENDING",
    startedAt: existing.startedAt,
    endedAt,
    durationMs: error.elapsedMs,
    timeoutMs: existing.timeoutMs,
    pendingOperationId: phase,
    pendingOperation: true,
    pendingOperationStatus: "PENDING",
    failureCode: error.code,
    failureReason: error.code,
    error,
    ...(error?.cause ? { cause: error.cause } : {}),
  })
  throw error
}
function logPhaseOperationFailure({
  error,
  phase,
  startedAt,
  now,
  logPhase,
  timeoutMs,
  pendingPhaseOperations,
  operationPromise,
} = {}) {
  const endedAt = now()
  const phaseStatus = getPhaseErrorStatus(error)
  const pending = pendingPhaseOperations.get(phase)
  const pendingOperation = pending?.operationPromise === operationPromise
  if (phaseStatus === "TIMED_OUT" && pendingOperation) {
    pending.timedOut = true
  }
  logPhase({
    phase,
    status: phaseStatus,
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt - startedAt),
    timeoutMs,
    pendingOperationId: phase,
    pendingOperation,
    pendingOperationStatus: pendingOperation ? "PENDING" : "SETTLED",
    failureCode: getSafeFailureReason(error),
    failureReason: getSafeFailureReason(error),
    error,
    ...(error?.cause ? { cause: error.cause } : {}),
  })
}
function logPendingPhaseSettlement({
  phase,
  startedAt,
  endedAt,
  timeoutMs,
  outcome,
  logPhase,
} = {}) {
  const failureError = outcome?.status === "rejected" ? outcome.reason : undefined
  const failureCode = failureError ? getSafeFailureReason(failureError) : undefined
  logPhase({
    phase,
    status: "PENDING_OPERATION_SETTLED",
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt - startedAt),
    timeoutMs,
    pendingOperationId: phase,
    pendingOperation: false,
    pendingOperationStatus: "SETTLED",
    ...(failureCode ? {
      failureCode,
      failureReason: failureCode,
      error: failureError,
      ...(failureError?.cause ? { cause: failureError.cause } : {}),
    } : {}),
  })
}
function createTrackedPhaseOperation({
  pendingPhaseOperations,
  phase,
  operation,
  timeoutMs,
  startedAt,
  now,
  setTimeoutFn,
  logPhase,
} = {}) {
  const controller = new AbortController()
  const timeout = createPhaseTimeout({
    phase,
    timeoutMs,
    startedAt,
    controller,
    now,
    setTimeoutFn,
  })
  const operationPromise = createPhaseOperationPromise({
    operation,
    controller,
  })
  trackPendingPhaseOperation({
    pendingPhaseOperations,
    phase,
    operationPromise,
    startedAt,
    timeoutMs,
    now,
    onSettled: (record) => logPendingPhaseSettlement({
      ...record,
      logPhase,
    }),
  })
  return {
    timeout,
    operationPromise,
  }
}
async function runTrackedPhaseOperation({
  timeout,
  operationPromise,
  isFailure,
  phase,
  startedAt,
  now,
  logPhase,
  timeoutMs,
  pendingPhaseOperations,
  clearTimeoutFn,
} = {}) {
  try {
    const outcome = timeout.promise
      ? await Promise.race([operationPromise, timeout.promise])
      : await operationPromise
    return resolvePhaseOutcome({
      outcome,
      timeoutError: timeout.getError(),
      isFailure,
      phase,
      startedAt,
      now,
      logPhase,
      timeoutMs,
      pendingPhaseOperations,
      operationPromise,
    })
  } catch (error) {
    logPhaseOperationFailure({
      error,
      phase,
      startedAt,
      now,
      logPhase,
      timeoutMs,
      pendingPhaseOperations,
      operationPromise,
    })
    throw error
  } finally {
    if (timeout.timeoutHandle !== undefined) {
      clearTimeoutFn(timeout.timeoutHandle)
    }
  }
}
async function executePhaseOperation({
  pendingPhaseOperations,
  phaseTimeoutMs,
  now,
  setTimeoutFn,
  clearTimeoutFn,
  logPhase,
  phase,
  operation,
  isFailure = isPhaseFailureResult,
  timeoutMs = phaseTimeoutMs,
} = {}) {
  assertNoPendingPhaseOperation({
    pendingPhaseOperations,
    phase,
    now,
    logPhase,
  })
  const startedAt = now()
  const {
    timeout,
    operationPromise,
  } = createTrackedPhaseOperation({
    pendingPhaseOperations,
    phase,
    operation,
    timeoutMs,
    startedAt,
    now,
    setTimeoutFn,
    logPhase,
  })
  logPhase({
    phase,
    status: "STARTED",
    startedAt,
    timeoutMs,
    pendingOperationId: phase,
    pendingOperation: true,
    pendingOperationStatus: "RUNNING",
  })
  return runTrackedPhaseOperation({
    timeout,
    operationPromise,
    isFailure,
    phase,
    startedAt,
    now,
    logPhase,
    timeoutMs,
    pendingPhaseOperations,
    clearTimeoutFn,
  })
}
function createRunPhase(dependencies = {}) {
  return (options = {}) => executePhaseOperation({
    ...dependencies,
    ...options,
  })
}

export {
  createRunPhase,
  executePhaseOperation,
  isPhaseFailureResult,
}
