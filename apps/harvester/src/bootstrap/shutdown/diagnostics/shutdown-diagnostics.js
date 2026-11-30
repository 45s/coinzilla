import { summarizeShutdownError, summarizeUnresolvedOrder } from "./shutdown-error-summary.js"
import { createPhaseRunner, DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS } from "../phases/create-phase-runner.js"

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
    strategyBlockers: context.strategyShutdownError?.shutdownDiagnostics?.strategyBlockers ??
      Object.freeze([]),
    strategySafety: context.strategyShutdownCoordinator?.getSafetySnapshot?.() ?? Object.freeze([]),
    pendingOperations: context.phaseRunner?.getPendingOperationsSnapshot?.() ?? Object.freeze([]),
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
  createShutdownDiagnostics,
  reportShutdownFailure,
  reportShutdownSetupFailure,
}
