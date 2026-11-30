import { summarizeShutdownError, summarizeUnresolvedOrder } from "./shutdown-error-summary.js"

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

export { createShutdownDiagnostics }
