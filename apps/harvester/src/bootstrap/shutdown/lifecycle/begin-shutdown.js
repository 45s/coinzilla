import {
  stopMarketIntake as stopMarketIntakeDefault,
  stopUserDataIntake as stopUserDataIntakeDefault,
  disconnectBroker as disconnectBrokerDefault,
} from "../../broker/cleanup-broker.js"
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
  try {
    const result = await phaseRunner.runPhase({
      phase,
      operation,
      isFailure,
      timeoutMs,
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
        result: { errors },
      })
    }
    return result
  } catch (error) {
    if (auditReason && !context.auditReasons.includes(auditReason)) {
      context.auditReasons.push(auditReason)
    }
    recordShutdownFailure({
      message,
      stage,
      error,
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
  })
  context.logger.error?.({
    message,
    stage,
    failure,
    errors: errorDetails,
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
function createInitialShutdownAuditReasons(preShutdownErrors) {
  return preShutdownErrors.length > 0 ? ["OPERATOR_CONTROL_SHUTDOWN_FAILED"] : []
}
function createShutdownContext({ options, stopOptions, shutdownRequestedAt }) {
  const {
    state,
    logger,
    tradingEnabled,
    getTradingEngine,
    subscriptions,
    bookSubscriptions,
    marketPriceIntake,
    getUserDataSubscription,
    broker,
    brokerName,
    eventPublisher,
    publishAccountSnapshot,
    publishClosingOpenOrdersSnapshot,
    stopMarketIntake = stopMarketIntakeDefault,
    stopUserDataIntake = stopUserDataIntakeDefault,
    disconnectBroker: disconnectBrokerOperation = disconnectBrokerDefault,
    now,
    runtimeSessionId,
    strategyShutdownCoordinator,
  } = options
  const shutdownCorrelationId = runtimeSessionId ?? null
  const context = {
    state,
    logger,
    tradingEnabled,
    tradingEngine: getTradingEngine(),
    userDataSubscription: getUserDataSubscription(),
    subscriptions,
    bookSubscriptions,
    marketPriceIntake,
    broker,
    brokerName,
    eventPublisher,
    publishAccountSnapshot,
    publishClosingOpenOrdersSnapshot,
    stopMarketIntake,
    stopUserDataIntake,
    disconnectBroker: disconnectBrokerOperation,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId,
    strategyShutdownCoordinator,
    beforeSharedServicesStop: stopOptions.beforeSharedServicesStop,
    shutdownStartedFromStatus: stopOptions.shutdownStartedFromStatus ?? state.status,
    preShutdownErrors: stopOptions.preShutdownErrors ?? [],
    auditReasons: createInitialShutdownAuditReasons(stopOptions.preShutdownErrors ?? []),
    stageFailures: [],
    unresolvedOrders: [],
    recoverySellFindings: [],
    recoverySellReconciliation: undefined,
    snapshotError: undefined,
    marketIntakeErrors: [],
    userDataIntakeErrors: [],
    disconnectErrors: [],
  }
  return context
}
function establishShutdownState({
  state,
  phaseRunner,
  shutdownRequestedAt,
  stopStateEstablishedLogged,
  now,
}) {
  const shutdownStartedFromStatus = state.status
  const stateEstablishedAt = now()
  state.stopped = true
  state.ready = false
  state.status = "STOPPING"
  if (!stopStateEstablishedLogged) {
    phaseRunner.logPhase({
      phase: "STOP_STATE_ESTABLISHED",
      status: "COMPLETED",
      durationMs: Math.max(0, stateEstablishedAt - shutdownRequestedAt),
    })
  }
  return shutdownStartedFromStatus
}

export {
  createFailureRecorder,
  createShutdownContext,
  establishShutdownState,
}
