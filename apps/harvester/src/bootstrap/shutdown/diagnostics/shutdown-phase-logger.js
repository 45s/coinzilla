function logSystem({ logger, ...data }) {
  if (typeof logger?.system === "function") {
    logger.system(data)
    return
  }
  logger?.info?.(data)
}
function logPhaseTransition({ logger, status, record }) {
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
  if (status === "PENDING") {
    logger?.warn?.(record)
    return
  }
  logger?.error?.(record)
}

function createPhaseLogger({ logger, now, shutdownRequestedAt, shutdownCorrelationId } = {}) {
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
    failureContext,
  } = {}) => {
    logPhaseTransition({
      logger,
      status,
      record: {
        message: `Harvester shutdown phase ${status.toLowerCase()}`,
        shutdownPhase: phase,
        phaseStatus: status,
        shutdownCorrelationId,
        elapsedMs: Math.max(0, now() - shutdownRequestedAt),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(pendingOperationId === undefined ? {} : { pendingOperationId }),
        ...(pendingOperation === undefined ? {} : { pendingOperation }),
        ...(pendingOperationStatus === undefined ? {} : { pendingOperationStatus }),
        ...(failureCode ? { failureCode } : {}),
        ...(error ? { error } : {}),
        ...(cause ? { cause } : {}),
        ...(failureContext ? { failureContext } : {}),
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
  return {
    record,
    failureCause,
  }
}

export function logShutdownStep(options = {}) {
  const {
    logger,
    status,
  } = options
  const {
    record,
    failureCause,
  } = createShutdownStepRecord(options)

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
  logger?.error?.({
    ...record,
    error: failureCause,
    ...(failureCause?.cause ? { cause: failureCause.cause } : {}),
    ...(failureCause?.context ? { failureContext: failureCause.context } : {}),
  })
}

export { createPhaseLogger }
