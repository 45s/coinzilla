const DEFAULT_SHUTDOWN_PROCESS_HOLD_INTERVAL_MS = 60_000

export function createShutdownProcessHold({
  setIntervalFn = ({ callback,
    intervalMs }) => setInterval(callback, intervalMs),
  clearIntervalFn = clearInterval,
} = {}) {
  const handle = setIntervalFn({
    callback: () => {},
    intervalMs: DEFAULT_SHUTDOWN_PROCESS_HOLD_INTERVAL_MS,
  })
  let released = false
  return () => {
    if (released) {
      return
    }
    clearIntervalFn(handle)
    released = true
  }
}

export function createShutdownTimeoutError({ phase,
  timeoutMs } = {}) {
  const error = new Error(`Harvester shutdown ${phase} exceeded its ${timeoutMs}ms deadline`)
  error.code = "HARVESTER_SHUTDOWN_STEP_TIMEOUT"
  error.phase = phase
  error.status = "TIMED_OUT"
  error.pendingOperation = true
  error.timeoutMs = timeoutMs
  return error
}

export function assertShutdownTimeout({
  phase,
  timeoutMs,
}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError(`Harvester shutdown ${phase} timeout must be a positive safe integer`)
  }
}

export async function waitForShutdownStep({ promise,
  phase,
  timeoutMs,
  setTimeoutFn,
  clearTimeoutFn }) {
  assertShutdownTimeout({
    phase,
    timeoutMs,
  })
  let timeoutHandle
  const timeoutPromise = new Promise((resolve) => {
    timeoutHandle = setTimeoutFn(() => resolve({
      status: "timed_out",
      error: createShutdownTimeoutError({
        phase,
        timeoutMs,
      }),
    }), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeoutFn(timeoutHandle)
    }
  }
}

export function getOrStartShutdownStepPromise({
  state,
  key,
  operation,
  isSuccess,
  createFailure,
}) {
  const existing = state.get(key)
  if (existing?.status === "pending") {
    return existing.promise
  }
  const trackedPromise = Promise.resolve()
    .then(operation)
    .then((value) => {
      if (isSuccess(value)) {
        state.set(key, {
          status: "completed",
          value,
        })
        return {
          status: "completed",
          value,
        }
      }
      state.delete(key)
      return {
        status: "failed",
        error: createFailure(value),
        value,
      }
    }, (error) => {
      state.delete(key)
      return {
        status: "failed",
        error,
      }
    })
  state.set(key, {
    status: "pending",
    promise: trackedPromise,
  })
  return trackedPromise
}

export function summarizeShutdownDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object") {
    return {}
  }
  return {
    shutdownDiagnostics: {
      strategyBlockerCount: Array.isArray(diagnostics.strategyBlockers)
        ? diagnostics.strategyBlockers.length
        : 0,
      pendingOperationCount: Array.isArray(diagnostics.pendingOperations)
        ? diagnostics.pendingOperations.length
        : 0,
    },
  }
}

export function summarizeShutdownError({ error, depth = 0 } = {}) {
  if (!error || depth > 3) {
    return undefined
  }
  return {
    name: error.name ?? "Error",
    code: typeof error.code === "string" ? error.code : null,
    phase: typeof error.phase === "string" ? error.phase : null,
    status: typeof error.status === "string" ? error.status : null,
    pendingOperation: error.pendingOperation === true,
    ...(Number.isFinite(error.timeoutMs) ? { timeoutMs: error.timeoutMs } : {}),
    ...(Number.isFinite(error.elapsedMs) ? { elapsedMs: error.elapsedMs } : {}),
    ...summarizeShutdownDiagnostics(error.shutdownDiagnostics),
    ...(error.cause ? {
      cause: summarizeShutdownError({
        error: error.cause,
        depth: depth + 1,
      }),
    } : {}),
  }
}

export function logShutdownDebug({ logger,
  shutdownCorrelationId,
  diagnosticEvent,
  phase,
  status,
  startedAt,
  timeoutMs,
  pendingOperation,
  error,
  reason } = {}) {
  try {
    logger?.debug?.({
      message: "Harvester process shutdown diagnostic",
      diagnosticArea: "HARVESTER_PROCESS_SHUTDOWN",
      diagnosticEvent,
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownPhase: phase,
      phaseStatus: status,
      ...(startedAt === undefined ? {} : {
        durationMs: Math.max(0, Date.now() - startedAt),
      }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(pendingOperation === undefined ? {} : { pendingOperation }),
      ...(reason === undefined ? {} : { shutdownReason: reason }),
      ...(error ? { error: summarizeShutdownError({ error }) } : {}),
    })
  } catch {
    // A diagnostic failure must never change process cleanup or lock safety.
  }
}

export function emitShutdownStepDiagnostic({
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  diagnosticEvent,
  phase,
  status,
  startedAt,
  timeoutMs,
  pendingOperation,
  error,
} = {}) {
  if (typeof logger?.debug === "function") {
    logShutdownDebug({
      logger,
      shutdownCorrelationId,
      diagnosticEvent,
      phase,
      status,
      startedAt,
      timeoutMs,
      pendingOperation,
      error,
    })
    return
  }
  try {
    fallbackDiagnostics?.({
      diagnosticEvent,
      phase,
      status,
      error,
      shutdownCorrelationId,
      startedAt,
      timeoutMs,
      pendingOperation,
    })
  } catch {
    // Fallback diagnostics must not interrupt cleanup or late settlement handling.
  }
}

export function logPendingShutdownStepSettlement({
  trackedPromise,
  phase,
  timeoutMs,
  startedAt,
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
} = {}) {
  trackedPromise.then((settlement) => emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_PENDING_OPERATION_SETTLED",
    phase,
    status: settlement.status === "completed" ? "COMPLETED" : "FAILED",
    startedAt,
    timeoutMs,
    pendingOperation: false,
    error: settlement.error,
  }))
}

export function resolveTrackedShutdownStepOutcome(options = {}) {
  const {
    outcome,
    phase,
    timeoutMs,
    startedAt,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
  } = options
  if (outcome.status === "timed_out") {
    emitShutdownStepDiagnostic({
      logger,
      fallbackDiagnostics,
      shutdownCorrelationId,
      diagnosticEvent: "STEP_TIMED_OUT",
      phase,
      status: "TIMED_OUT",
      startedAt,
      timeoutMs,
      pendingOperation: true,
      error: outcome.error,
    })
    logPendingShutdownStepSettlement(options)
    return {
      ok: false,
      error: outcome.error,
    }
  }
  const failed = outcome.status === "failed"
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: failed ? "STEP_FAILED" : "STEP_COMPLETED",
    phase,
    status: failed ? "FAILED" : "COMPLETED",
    startedAt,
    timeoutMs,
    error: outcome.error,
  })
  return failed
    ? {
      ok: false,
      error: outcome.error,
    }
    : {
      ok: true,
      value: outcome.value,
    }
}

export async function awaitTrackedShutdownStep(options = {}) {
  const outcome = await waitForShutdownStep({
    promise: options.trackedPromise,
    phase: options.phase,
    timeoutMs: options.timeoutMs,
    setTimeoutFn: options.setTimeoutFn,
    clearTimeoutFn: options.clearTimeoutFn,
  })
  return resolveTrackedShutdownStepOutcome({
    ...options,
    outcome,
  })
}

export function emitShutdownStepStarted({ logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  phase,
  startedAt,
  timeoutMs } = {}) {
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_STARTED",
    phase,
    status: "STARTED",
    startedAt,
    timeoutMs,
  })
}

export function getCompletedShutdownStep({ state,
  key,
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  phase,
  startedAt,
  timeoutMs } = {}) {
  const existing = state.get(key)
  if (existing?.status !== "completed") {
    return null
  }
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_ALREADY_COMPLETED",
    phase,
    status: "COMPLETED",
    startedAt,
    timeoutMs,
  })
  return {
    ok: true,
    value: existing.value,
  }
}

export async function runShutdownStep({
  state,
  shutdownCorrelationId,
  key,
  phase,
  operation,
  timeoutMs,
  isSuccess,
  createFailure,
  setTimeoutFn,
  clearTimeoutFn,
  logger,
  fallbackDiagnostics,
}) {
  const startedAt = Date.now()
  emitShutdownStepStarted({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    phase,
    startedAt,
    timeoutMs,
  })
  const completed = getCompletedShutdownStep({
    state,
    key,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    phase,
    startedAt,
    timeoutMs,
  })
  if (completed) {
    return completed
  }
  const trackedPromise = getOrStartShutdownStepPromise({
    state,
    key,
    operation,
    isSuccess,
    createFailure,
  })
  return awaitTrackedShutdownStep({
    trackedPromise,
    phase,
    timeoutMs,
    setTimeoutFn,
    clearTimeoutFn,
    startedAt,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
  })
}

export function logShutdownFailure({ logger,
  phase,
  error } = {}) {
  process.exitCode = 1
  try {
    logger?.error?.({
      message: "Harvester shutdown is incomplete; process lock remains held.",
      shutdownPhase: phase,
      error,
      shutdownDiagnostics: error?.shutdownDiagnostics,
    })
  } catch {
    // A failed diagnostic must not weaken the process-lock safety barrier.
  }
}
