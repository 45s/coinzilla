import { createShutdownDiagnostics } from "../diagnostics/shutdown-diagnostics.js"
import { summarizeShutdownError } from "../diagnostics/shutdown-error-summary.js"

function getResultErrors({ result, fallbackMessage }) {
  if (Array.isArray(result)) {
    return result
  }
  if (result?.ok === false) {
    return result.errors?.length > 0 ? result.errors : [new Error(fallbackMessage)]
  }
  return []
}

async function disconnectBroker(context) {
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "BROKER_DISCONNECT",
    operation: () => context.disconnectBroker({
      broker: context.broker,
      brokerName: context.brokerName,
      eventPublisher: context.eventPublisher,
      logger: context.logger,
    }),
    stage: "BROKER_DISCONNECT",
    message: "Broker disconnect failed",
  })
  context.disconnectErrors = getResultErrors({
    result,
    fallbackMessage: "Broker disconnect failed",
  })
}
async function stopOperatorControlAfterSafety(context) {
  if (typeof context.beforeSharedServicesStop !== "function") {
    return
  }
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "OPERATOR_CONTROL_STOP",
    operation: () => context.beforeSharedServicesStop(),
    stage: "OPERATOR_CONTROL_STOP",
    message: "Operator control shutdown failed",
  })
  context.preShutdownErrors.push(...getResultErrors({
    result,
    fallbackMessage: "Operator control shutdown failed",
  }))
}
function buildCleanupErrors(context) {
  const shutdownAuditFailed = context.tradingEnabled && context.auditReasons.length > 0
  const auditError = shutdownAuditFailed
    ? new Error(`CLOSING account audit is incomplete: ${context.auditReasons.join(", ")}`)
    : undefined
  return [
    ...context.preShutdownErrors,
    ...context.marketIntakeErrors,
    ...context.userDataIntakeErrors,
    ...context.disconnectErrors,
    ...(context.snapshotError ? [context.snapshotError] : []),
    ...(auditError ? [auditError] : []),
  ]
}
function finalizeShutdown({ context, cleanupErrors }) {
  const shutdownDiagnostics = createShutdownDiagnostics({
    context,
    cleanupErrors,
  })
  if (cleanupErrors.length > 0) {
    context.state.status = "SHUTDOWN_INCOMPLETE"
    context.logger.error?.({
      message: "Shutdown incomplete; runtime did not reach STOPPED",
      ...shutdownDiagnostics,
    })
    context.phaseRunner.logPhase({
      phase: "SHUTDOWN_FAILED",
      status: "FAILED",
      durationMs: Math.max(0, context.now() - context.shutdownRequestedAt),
      failureReason: "SHUTDOWN_INCOMPLETE",
    })
    const shutdownError = new AggregateError(cleanupErrors, "Harvester shutdown was incomplete")
    shutdownError.shutdownDiagnostics = shutdownDiagnostics
    throw shutdownError
  }
  context.state.status = "STOPPED"
  context.phaseRunner.logPhase({
    phase: "RUNTIME_SHUTDOWN_COMPLETED",
    status: "COMPLETED",
    durationMs: Math.max(0, context.now() - context.shutdownRequestedAt),
  })
}

export {
  buildCleanupErrors,
  disconnectBroker,
  finalizeShutdown,
  stopOperatorControlAfterSafety,
}
