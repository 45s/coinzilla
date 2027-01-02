function summarizeShutdownDiagnosticError(error) {
  return {
    name: error.name ?? "Error",
    code: typeof error.code === "string" ? error.code : null,
    phase: typeof error.phase === "string" ? error.phase : null,
    status: typeof error.status === "string" ? error.status : null,
  }
}

function logDebug({ logger,
  ...data }) {
  const { error, cause, ...safeData } = data
  try {
    logger?.debug?.({
      ...safeData,
      ...(error ? { error: summarizeShutdownDiagnosticError(error) } : {}),
      ...(cause ? { cause: summarizeShutdownDiagnosticError(cause) } : {}),
      diagnosticLevel: "DEBUG",
      diagnosticArea: "HARVESTER_SHUTDOWN",
    })
  } catch {
    // Diagnostics must never change shutdown behavior.
  }
}

function logSystem({ logger,
  ...data }) {
  try {
    if (typeof logger?.system === "function") {
      logger.system(data)
      return
    }
    logger?.info?.(data)
  } catch {
    // Logging is observational and must not alter the shutdown result.
  }
}
function logPhaseTransition({ logger,
  status,
  record }) {
  logDebug({
    logger,
    ...record,
    message: "Harvester shutdown phase diagnostic",
    diagnosticEvent: "SHUTDOWN_PHASE_TRANSITION",
  })
  if (status === "STARTED" || status === "COMPLETED") {
    logSystem({
      logger,
      ...record,
    })
    return
  }
  try {
    if (status === "PENDING" || status === "PENDING_OPERATION_SETTLED") {
      logger?.warn?.(record)
      return
    }
    logger?.error?.(record)
  } catch {
    // A failed diagnostic transport must not mask the original phase outcome.
  }
}

function createPhaseLogger({ logger,
  now,
  shutdownRequestedAt,
  shutdownCorrelationId } = {}) {
  return ({
    phase,
    status,
    durationMs,
    failureReason,
    startedAt,
    endedAt,
    timeoutMs,
    pendingOperationId,
    pendingOperation,
    pendingOperationStatus,
    failureCode,
    error,
    cause,
  } = {}) => {
    logPhaseTransition({
      logger,
      status,
      record: {
        message: `Harvester shutdown phase ${status.toLowerCase()}`,
        shutdownPhase: phase,
        phaseStatus: status,
        shutdownCorrelationId,
        timestamp: new Date().toISOString(),
        elapsedMs: Math.max(0, now() - shutdownRequestedAt),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(pendingOperationId === undefined ? {} : { pendingOperationId }),
        ...(pendingOperation === undefined ? {} : { pendingOperation }),
        ...(pendingOperationStatus === undefined ? {} : { pendingOperationStatus }),
        ...(failureCode ? { failureCode } : {}),
        ...(error ? {
          failureName: error.name ?? "Error",
          error,
        } : {}),
        ...(cause ? { cause } : {}),
        ...(failureReason ? { failureReason } : {}),
      },
    })
  }
}

function getFailureCause(error) {
  if (error instanceof AggregateError && error.errors.length === 1) {
    return error.errors[0]
  }
  return error
}

function createShutdownStepRecord({
  now,
  shutdownRequestedAt,
  shutdownCorrelationId,
  step,
  status,
  startedAt,
  error,
} = {}) {
  const failureCause = getFailureCause(error)
  const endedAt = now()
  const effectiveStartedAt = startedAt ?? endedAt
  const durationMs = startedAt === undefined
    ? undefined
    : Math.max(0, endedAt - startedAt)
  const record = {
    message: `Harvester shutdown step ${status.toLowerCase()}`,
    operation: "harvester-shutdown-step",
    shutdownStep: step,
    stepStatus: status,
    shutdownCorrelationId,
    startedAt: effectiveStartedAt,
    ...(status === "STARTED" ? {} : { endedAt }),
    elapsedMs: Math.max(0, endedAt - shutdownRequestedAt),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(error ? {
      failureCode: failureCause.code ?? "SHUTDOWN_STEP_FAILED",
      failureName: error.name ?? "Error",
    } : {}),
  }
  return { record }
}

export function logShutdownStep(options = {}) {
  const {
    logger,
    status,
    error,
  } = options
  const {
    record,
  } = createShutdownStepRecord(options)
  logDebug({
    logger,
    ...record,
    message: "Harvester shutdown step diagnostic",
    diagnosticEvent: "SHUTDOWN_STEP_TRANSITION",
    ...(error ? {
      error,
      ...(error?.cause ? { cause: error.cause } : {}),
    } : {}),
  })

  if (status === "STARTED") {
    logSystem({
      logger,
      ...record,
    })
    return
  }
  if (status === "COMPLETED") {
    logSystem({
      logger,
      ...record,
    })
    return
  }
  try {
    logger?.error?.({
      ...record,
      error,
      ...(error?.cause ? { cause: error.cause } : {}),
    })
  } catch {
    // Preserve the lifecycle failure when its diagnostic transport is unavailable.
  }
}

export { createPhaseLogger }
