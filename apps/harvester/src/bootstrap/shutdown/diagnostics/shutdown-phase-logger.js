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
  return ({ phase, status, durationMs, failureReason } = {}) => {
    logPhaseTransition({
      logger,
      status,
      record: {
        message: `Harvester shutdown phase ${status.toLowerCase()}`,
        shutdownPhase: phase,
        phaseStatus: status,
        shutdownCorrelationId,
        elapsedMs: Math.max(0, now() - shutdownRequestedAt),
        ...(durationMs === undefined ? {} : { durationMs }),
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
  const durationMs = startedAt === undefined
    ? undefined
    : Math.max(0, now() - startedAt)
  const record = {
    message: `Harvester shutdown step ${status.toLowerCase()}`,
    operation: "harvester-shutdown-step",
    shutdownStep: step,
    stepStatus: status,
    shutdownCorrelationId,
    elapsedMs: Math.max(0, now() - shutdownRequestedAt),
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
