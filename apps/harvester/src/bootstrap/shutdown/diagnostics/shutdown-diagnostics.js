import { summarizeShutdownDiagnosticValue, summarizeShutdownError, summarizeUnresolvedOrder } from "./shutdown-error-summary.js"
import { createPhaseRunner, DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS } from "../phases/create-phase-runner.js"

function getResultErrors({ result, fallbackMessage }) {
  if (Array.isArray(result)) {
    return result
  }
  if (result?.ok === false) {
    return result.errors?.length > 0 ? result.errors : [new Error(fallbackMessage)]
  }
  return []
}

async function runShutdownPhaseSafely({ context, phaseRunner, logShutdownFailure: recordShutdownFailure, options }) {
  const {
    phase,
    operation,
    stage,
    message,
    auditReason,
    isFailure,
    timeoutMs,
  } = options
  const startedAt = context.now?.() ?? Date.now()
  const input = {
    phase,
    stage: stage ?? phase ?? "UNKNOWN",
    timeoutMs: timeoutMs ?? null,
    deadlineAt: Number.isFinite(context.shutdownRequestedAt) && Number.isFinite(timeoutMs)
      ? context.shutdownRequestedAt + timeoutMs
      : null,
  }
  context.logger?.debug?.({
    message: "Harvester shutdown phase execution input",
    diagnosticArea: "HARVESTER_SHUTDOWN",
    diagnosticEvent: "SHUTDOWN_PHASE_INPUT",
    shutdownCorrelationId: context.shutdownCorrelationId,
    timestamp: new Date().toISOString(),
    input,
  })
  try {
    const result = await phaseRunner.runPhase({
      phase,
      operation,
      isFailure,
      timeoutMs,
    })
    const endedAt = context.now?.() ?? Date.now()
    const output = summarizeShutdownDiagnosticValue(result)
    context.logger?.debug?.({
      message: "Harvester shutdown phase execution output",
      diagnosticArea: "HARVESTER_SHUTDOWN",
      diagnosticEvent: "SHUTDOWN_PHASE_OUTPUT",
      shutdownCorrelationId: context.shutdownCorrelationId,
      timestamp: new Date().toISOString(),
      phase,
      stage: stage ?? phase ?? "UNKNOWN",
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      input,
      output,
      resultStatus: result?.ok === false ? "FAILED" : "COMPLETED",
    })
    const failed = isFailure
      ? isFailure(result)
      : phaseRunner.isPhaseFailure(result)
    if (failed) {
      if (auditReason && !context.auditReasons.includes(auditReason)) {
        context.auditReasons.push(auditReason)
      }
      const errors = Array.isArray(result)
        ? result.flatMap((entry) => {
          if (entry?.status === "rejected") {
            return [entry.reason ?? new Error(message)]
          }
          if (entry?.status === "fulfilled") {
            return getResultErrors({
              result: entry.value,
              fallbackMessage: message,
            })
          }
          return [entry]
        })
        : result?.errors ?? []
      recordShutdownFailure({
        message,
        stage,
        result: { errors, output, startedAt, endedAt, durationMs: Math.max(0, endedAt - startedAt) },
      })
    }
    return result
  } catch (error) {
    const endedAt = context.now?.() ?? Date.now()
    context.logger?.error?.({
      message: "Harvester shutdown phase execution threw",
      diagnosticArea: "HARVESTER_SHUTDOWN",
      diagnosticEvent: "SHUTDOWN_PHASE_THROWN",
      shutdownCorrelationId: context.shutdownCorrelationId,
      timestamp: new Date().toISOString(),
      phase,
      stage: stage ?? phase ?? "UNKNOWN",
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      input,
      error: summarizeShutdownError({ error }),
    })
    if (auditReason && !context.auditReasons.includes(auditReason)) {
      context.auditReasons.push(auditReason)
    }
    recordShutdownFailure({
      message,
      stage,
      error,
      result: { startedAt, endedAt, durationMs: Math.max(0, endedAt - startedAt), input },
    })
    return {
      ok: false,
      errors: [error],
    }
  }
}

function getShutdownFailureErrors({ message, result, error }) {
  if (error) {
    return [error]
  }
  return result?.errors?.length ? result.errors : [new Error(message)]
}

function getShutdownFailureMetadata({ result, error, errors }) {
  const failure = result?.failure ?? error?.recoveryFailure ??
    errors.find((entry) => entry?.recoveryFailure)?.recoveryFailure
  if (!failure) {
    return null
  }
  return {
    category: failure.category ?? null,
    stage: failure.stage ?? null,
    retryable: typeof failure.retryable === "boolean" ? failure.retryable : null,
  }
}

function logShutdownFailure({ context, message, stage, result, error }) {
  const errors = getShutdownFailureErrors({ message,
    result,
    error })
  const failure = getShutdownFailureMetadata({ result,
    error,
    errors })
  const errorDetails = errors.map((entry) => summarizeShutdownError({ error: entry }))
  context.stageFailures.push({
    stage: stage ?? "UNKNOWN",
    failure,
    errors: errorDetails,
    ...(result ? { result: summarizeShutdownDiagnosticValue(result) } : {}),
  })
  context.logger.error?.({
    message,
    stage,
    failure,
    errors: errorDetails,
    ...(result ? { result: summarizeShutdownDiagnosticValue(result) } : {}),
    originalErrors: errors,
    shutdownCorrelationId: context.shutdownCorrelationId,
  })
}

function createFailureRecorder({ context, phaseRunner }) {
  const recordFailure = (options = {}) => logShutdownFailure({
    context,
    ...options,
  })
  const runPhaseSafely = (options = {}) => runShutdownPhaseSafely({
    context,
    phaseRunner,
    logShutdownFailure: recordFailure,
    options,
  })
  return {
    logShutdownFailure: recordFailure,
    runPhaseSafely,
  }
}

function createRecoverySellDiagnostics(context) {
  const reconciliation = context.recoverySellReconciliation
  const recoverySellReconciliation = reconciliation?.ok === true
    ? Object.freeze({
      ok: true,
      reconciledSymbols: reconciliation.data?.reconciledSymbols ?? [],
    })
    : Object.freeze({ ok: false })
  return {
    recoverySellReconciliation,
    recoverySellFindings: Object.freeze(context.recoverySellFindings.map((finding) =>
      Object.freeze({ ...finding }))),
  }
}
function createStageFailureDiagnostics(context) {
  return {
    failureReasons: Object.freeze(context.stageFailures.flatMap((entry) =>
      entry.errors.map((error) => error.failureStage ?? error.code ?? error.name))),
    stageFailures: Object.freeze(context.stageFailures.map((failure) => Object.freeze({
      stage: failure.stage,
      failure: failure.failure ? Object.freeze({ ...failure.failure }) : null,
      errors: Object.freeze(failure.errors.map((error) => Object.freeze({ ...error }))),
      ...(failure.result ? { result: summarizeShutdownDiagnosticValue(failure.result) } : {}),
    }))),
  }
}
function createUserDataShutdownDiagnostics(state) {
  const retryableFailure = state.retryableRecoveryFailure
  return Object.freeze({
    accountingFailed: state.accountingFailed === true,
    requiresReconciliation: state.requiresReconciliation === true,
    safetyHaltRequired: state.safetyHaltRequired === true,
    retryableRecoveryFailure: retryableFailure
      ? Object.freeze({
        generation: retryableFailure.generation,
        category: retryableFailure.category,
        stage: retryableFailure.stage,
        retryable: retryableFailure.retryable,
      })
      : null,
    recoveryGeneration: Number.isSafeInteger(state.recoveryGeneration)
      ? state.recoveryGeneration
      : null,
    lastAcknowledgedRecoveryGeneration: Number.isSafeInteger(state.lastAcknowledgedRecoveryGeneration)
      ? state.lastAcknowledgedRecoveryGeneration
      : null,
  })
}
function createShutdownDiagnostics({ context, cleanupErrors }) {
  return Object.freeze({
    previousStatus: context.shutdownStartedFromStatus ?? null,
    shutdownCorrelationId: context.shutdownCorrelationId,
    auditReasons: Object.freeze([...context.auditReasons]),
    ...createRecoverySellDiagnostics(context),
    ...createStageFailureDiagnostics(context),
    cleanupFailures: Object.freeze(cleanupErrors.map((error) => Object.freeze(
      summarizeShutdownError({ error }),
    ))),
    userData: createUserDataShutdownDiagnostics(context.state),
    unresolvedOrders: Object.freeze(context.unresolvedOrders.map((order) =>
      Object.freeze(summarizeUnresolvedOrder(order)))),
    strategyBlockers: summarizeShutdownDiagnosticValue(
      context.strategyShutdownError?.strategyBlockers ??
      context.strategyShutdownError?.shutdownDiagnostics?.strategyBlockers ??
      context.strategyShutdownCoordinator?.getSafetySnapshot?.() ?? []),
    strategySafety: summarizeShutdownDiagnosticValue(context.strategyShutdownCoordinator?.getSafetySnapshot?.() ?? []),
    pendingOperations: summarizeShutdownDiagnosticValue(context.phaseRunner?.getPendingOperationsSnapshot?.() ?? []),
  })
}

function reportShutdownFailure({ error, context, state, options, phaseRunner, shutdownRequestedAt, now } = {}) {
  context.strategyShutdownError = error
  state.status = "SHUTDOWN_INCOMPLETE"
  const diagnostics = createShutdownDiagnostics({
    context,
    cleanupErrors: [error],
  })
  const errorDiagnostics = error.shutdownDiagnostics ?? {}
  error.shutdownDiagnostics = {
    ...diagnostics,
    ...errorDiagnostics,
    strategyBlockers: errorDiagnostics.strategyBlockers ?? diagnostics.strategyBlockers,
    pendingOperations: [
      ...(diagnostics.pendingOperations ?? []),
      ...(errorDiagnostics.pendingOperations ?? []),
    ],
  }
  options.logger?.error?.({
    message: "Shutdown incomplete; STOPPED was not recorded and remaining runtime services are retained",
    ...error.shutdownDiagnostics,
  })
  phaseRunner.logPhase({
    phase: "SHUTDOWN_FAILED",
    status: "FAILED",
    durationMs: Math.max(0, now() - shutdownRequestedAt),
    failureReason: error.code ?? error.name ?? "SHUTDOWN_INCOMPLETE",
  })
  throw error
}

function reportShutdownSetupFailure({
  error,
  state,
  options,
  now,
  runtimeSessionId,
  strategyShutdownCoordinator,
  pendingPhaseOperations,
} = {}) {
  const shutdownStartedFromStatus = state.status
  state.stopped = true
  state.ready = false
  const shutdownRequestedAt = now()
  const phaseRunner = createPhaseRunner({
    logger: options.logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId: runtimeSessionId ?? null,
    phaseTimeoutMs: options.phaseTimeoutMs ?? DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
    setTimeoutFn: options.setTimeoutFn,
    clearTimeoutFn: options.clearTimeoutFn,
    pendingPhaseOperations,
  })
  return reportShutdownFailure({
    error,
    state,
    options,
    phaseRunner,
    shutdownRequestedAt,
    now,
    context: {
      shutdownStartedFromStatus,
      shutdownCorrelationId: runtimeSessionId ?? null,
      auditReasons: [],
      recoverySellFindings: [],
      stageFailures: [],
      state,
      unresolvedOrders: [],
      strategyShutdownCoordinator,
    },
  })
}

export {
  createFailureRecorder,
  createShutdownDiagnostics,
  reportShutdownFailure,
  reportShutdownSetupFailure,
}
