export const DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS = 30_000

function logSystem({ logger, ...data }) {
  if (typeof logger?.system === "function") {
    logger.system(data)
    return
  }
  logger?.info?.(data)
}

function addStringOrderField({ summary, order, field, value = order?.[field] }) {
  if (typeof value === "string") {
    summary[field] = value
  }
}

function addQuantityOrderField({ summary, order, field }) {
  const amount = order?.[field]?.amount
  if (amount !== undefined) {
    summary[field] = amount
  }
}

function summarizeUnresolvedOrder(order) {
  const summary = {}
  addStringOrderField({
    summary,
    order,
    field: "symbol",
    value: order?.market?.symbol ?? order?.symbol,
  })
  for (const field of ["side", "clientOrderId", "brokerOrderId", "status"]) {
    addStringOrderField({ summary,
      order,
      field })
  }
  for (const field of ["executedQuantity", "originalQuantity"]) {
    addQuantityOrderField({ summary,
      order,
      field })
  }
  return summary
}

function getSafeFailureReason(error) {
  return error?.recoveryFailure?.stage ??
    (typeof error?.code === "string" ? error.code : null) ??
    error?.name ??
    "UNKNOWN"
}

function createPhaseTimeoutError({ phase, timeoutMs, elapsedMs } = {}) {
  const error = new Error("Shutdown phase exceeded its configured deadline while the operation remained pending")
  error.code = "SHUTDOWN_PHASE_TIMEOUT"
  error.phase = phase
  error.status = "TIMED_OUT"
  error.pendingOperation = true
  error.timeoutMs = timeoutMs
  error.elapsedMs = elapsedMs
  return error
}

function createPendingPhaseError({ phase, pending, now } = {}) {
  const error = new Error("A previous shutdown phase operation is still pending")
  error.code = "SHUTDOWN_PHASE_STILL_RUNNING"
  error.phase = phase
  error.status = "PENDING"
  error.pendingOperation = true
  error.timeoutMs = pending.timeoutMs
  error.elapsedMs = Math.max(0, now() - pending.startedAt)
  return error
}

function createPhaseLogger({ logger, now, shutdownRequestedAt, shutdownCorrelationId } = {}) {
  return ({ phase, status, durationMs, failureReason } = {}) => {
    logSystem({
      logger,
      message: `Harvester shutdown phase ${status.toLowerCase()}`,
      shutdownPhase: phase,
      phaseStatus: status,
      shutdownCorrelationId,
      elapsedMs: Math.max(0, now() - shutdownRequestedAt),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(failureReason ? { failureReason } : {}),
    })
  }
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

function getPendingPhaseOperationsSnapshot({ pendingPhaseOperations, now } = {}) {
  return Object.freeze(
    [...pendingPhaseOperations.entries()].map(([phase, pending]) => Object.freeze({
      phase,
      status: "PENDING",
      pendingOperation: true,
      startedAt: pending.startedAt,
      timeoutMs: pending.timeoutMs,
      elapsedMs: Math.max(0, now() - pending.startedAt),
    })),
  )
}

function createPhaseTimeout({ phase, timeoutMs, startedAt, controller, now, setTimeoutFn } = {}) {
  if (timeoutMs === null) {
    return {
      promise: null,
      timeoutHandle: undefined,
      getError: () => undefined,
    }
  }
  let timeoutHandle
  let timeoutError
  const promise = new Promise((resolve) => {
    timeoutHandle = setTimeoutFn({
      phase,
      timeoutMs,
      callback: () => {
        const error = createPhaseTimeoutError({
          phase,
          timeoutMs,
          elapsedMs: Math.max(0, now() - startedAt),
        })
        timeoutError = error
        controller.abort(error)
        resolve({
          status: "timed_out",
          error,
        })
      },
    })
  })
  return {
    promise,
    timeoutHandle,
    getError: () => timeoutError,
  }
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

function trackPendingPhaseOperation({ pendingPhaseOperations, phase, operationPromise, startedAt, timeoutMs } = {}) {
  pendingPhaseOperations.set(phase, {
    operationPromise,
    startedAt,
    timeoutMs,
  })
  operationPromise.then(() => {
    if (pendingPhaseOperations.get(phase)?.operationPromise === operationPromise) {
      pendingPhaseOperations.delete(phase)
    }
  })
}

function resolvePhaseOutcome({ outcome, timeoutError, isFailure, phase, startedAt, now, logPhase } = {}) {
  if (timeoutError) {
    throw timeoutError
  }
  if (outcome.status === "timed_out") {
    throw outcome.error
  }
  if (outcome.status === "rejected") {
    throw outcome.reason
  }
  const failed = isFailure(outcome.value)
  logPhase({
    phase,
    status: failed ? "FAILED" : "COMPLETED",
    durationMs: Math.max(0, now() - startedAt),
    ...(failed ? { failureReason: getPhaseFailureReason(outcome.value) } : {}),
  })
  return outcome.value
}

function getPhaseErrorStatus(error) {
  if (error?.code === "SHUTDOWN_PHASE_TIMEOUT") {
    return "TIMED_OUT"
  }
  if (error?.code === "SHUTDOWN_PHASE_STILL_RUNNING") {
    return "PENDING"
  }
  return "FAILED"
}

function assertNoPendingPhaseOperation({ pendingPhaseOperations, phase, now, logPhase } = {}) {
  const existing = pendingPhaseOperations.get(phase)
  if (!existing) {
    return
  }
  const error = createPendingPhaseError({
    phase,
    pending: existing,
    now,
  })
  logPhase({
    phase,
    status: "PENDING",
    durationMs: error.elapsedMs,
    failureReason: error.code,
  })
  throw error
}

function logPhaseOperationFailure({ error, phase, startedAt, now, logPhase } = {}) {
  logPhase({
    phase,
    status: getPhaseErrorStatus(error),
    durationMs: Math.max(0, now() - startedAt),
    failureReason: getSafeFailureReason(error),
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
  })
  return {
    timeout,
    operationPromise,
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
  const { timeout, operationPromise } = createTrackedPhaseOperation({
    pendingPhaseOperations,
    phase,
    operation,
    timeoutMs,
    startedAt,
    now,
    setTimeoutFn,
  })
  logPhase({
    phase,
    status: "STARTED",
  })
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
    })
  } catch (error) {
    logPhaseOperationFailure({
      error,
      phase,
      startedAt,
      now,
      logPhase,
    })
    throw error
  } finally {
    if (timeout.timeoutHandle !== undefined) {
      clearTimeoutFn(timeout.timeoutHandle)
    }
  }
}

function createRunPhase(dependencies = {}) {
  return (options = {}) => executePhaseOperation({
    ...dependencies,
    ...options,
  })
}

export function createPhaseRunner({
  logger,
  now,
  shutdownRequestedAt,
  shutdownCorrelationId,
  phaseTimeoutMs = DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
  setTimeoutFn = ({ callback, timeoutMs }) => setTimeout(callback, timeoutMs),
  clearTimeoutFn = (handle) => clearTimeout(handle),
  pendingPhaseOperations = new Map(),
} = {}) {
  const logPhase = createPhaseLogger({
    logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId,
  })
  const runPhase = createRunPhase({
    pendingPhaseOperations,
    phaseTimeoutMs,
    now,
    setTimeoutFn,
    clearTimeoutFn,
    logPhase,
  })
  return {
    logPhase,
    isPhaseFailure: isPhaseFailureResult,
    runPhase,
    getPendingOperationsSnapshot: () => getPendingPhaseOperationsSnapshot({
      pendingPhaseOperations,
      now,
    }),
  }
}
