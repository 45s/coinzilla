import {
  stopMarketIntake as stopMarketIntakeDefault,
  stopUserDataIntake as stopUserDataIntakeDefault,
  disconnectBroker as disconnectBrokerDefault,
} from "../../broker/cleanup-broker.js"
import { summarizeShutdownError } from "../diagnostics/shutdown-error-summary.js"
import { createPhaseRunner, DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS } from "../phases/create-phase-runner.js"
import { logShutdownStep } from "../diagnostics/shutdown-phase-logger.js"
import { createFailureRecorder, reportShutdownSetupFailure } from "../diagnostics/shutdown-diagnostics.js"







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

function createShutdownPhaseRunner({
  logger,
  now,
  shutdownRequestedAt,
  shutdownCorrelationId,
  phaseTimeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
  pendingPhaseOperations,
} = {}) {
  return createPhaseRunner({
    logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId,
    phaseTimeoutMs,
    setTimeoutFn,
    clearTimeoutFn,
    pendingPhaseOperations,
  })
}

function createShutdownRuntimeContext({
  options,
  now,
  runtimeSessionId,
  strategyShutdownCoordinator,
  preShutdownErrors,
  shutdownStartedFromStatus,
  beforeSharedServicesStop,
  shutdownRequestedAt,
  phaseRunner,
} = {}) {
  const context = createShutdownContext({
    options: {
      ...options,
      now,
      runtimeSessionId,
      strategyShutdownCoordinator,
    },
    stopOptions: {
      preShutdownErrors,
      shutdownStartedFromStatus,
      beforeSharedServicesStop,
    },
    shutdownRequestedAt,
  })
  context.phaseRunner = phaseRunner
  context.failureRecorder = createFailureRecorder({
    context,
    phaseRunner,
  })
  return context
}

function createShutdownRequestContext({
  options,
  state,
  now,
  runtimeSessionId,
  strategyShutdownCoordinator,
  stopOptions,
  pendingPhaseOperations,
} = {}) {
  const {
    requestedAt,
    requestLogged = false,
    stopStateEstablishedLogged = false,
    preShutdownErrors = [],
    beforeSharedServicesStop,
  } = stopOptions
  const shutdownRequestedAt = requestedAt ?? now()
  const shutdownCorrelationId = runtimeSessionId ?? null
  const phaseRunner = createShutdownPhaseRunner({
    logger: options.logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId,
    phaseTimeoutMs: options.phaseTimeoutMs ?? DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
    setTimeoutFn: options.setTimeoutFn,
    clearTimeoutFn: options.clearTimeoutFn,
    pendingPhaseOperations,
  })
  if (!requestLogged) {
    phaseRunner.logPhase({
      phase: "SHUTDOWN_REQUESTED",
      status: "COMPLETED",
      durationMs: 0,
    })
  }
  const shutdownStartedFromStatus = establishShutdownState({
    state,
    phaseRunner,
    shutdownRequestedAt,
    stopStateEstablishedLogged,
    now,
  })
  const context = createShutdownRuntimeContext({
    options,
    now,
    runtimeSessionId,
    strategyShutdownCoordinator,
    preShutdownErrors,
    shutdownStartedFromStatus,
    beforeSharedServicesStop,
    shutdownRequestedAt,
    phaseRunner,
  })
  return {
    context,
    phaseRunner,
    shutdownRequestedAt,
  }
}

function logShutdownStepBoundary({
  options,
  now,
  shutdownRequestedAt,
  runtimeSessionId,
  step,
  status,
  startedAt,
  error,
} = {}) {
  logShutdownStep({
    logger: options.logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId: runtimeSessionId ?? null,
    step,
    status,
    startedAt,
    error,
  })
}

function beginStrategyShutdown({
  options,
  now,
  shutdownRequestedAt,
  runtimeSessionId,
  strategyShutdownCoordinator,
  state,
  pendingPhaseOperations,
} = {}) {
  const startedAt = now()
  const log = ({ status, error } = {}) => logShutdownStepBoundary({
    options,
    now,
    shutdownRequestedAt,
    runtimeSessionId,
    step: "BEGIN_SHUTDOWN",
    status,
    startedAt,
    error,
  })
  log({ status: "STARTED" })
  try {
    strategyShutdownCoordinator.beginShutdown()
    log({ status: "COMPLETED" })
  } catch (error) {
    log({
      status: "FAILED",
      error,
    })
    reportShutdownSetupFailure({
      error,
      state,
      options,
      now,
      runtimeSessionId,
      strategyShutdownCoordinator,
      pendingPhaseOperations,
    })
  }
}

function createShutdownRuntime({
  options,
  state,
  now,
  runtimeSessionId,
  strategyShutdownCoordinator,
  stopOptions,
  pendingPhaseOperations,
  shutdownRequestedAt,
} = {}) {
  const startedAt = now()
  const log = ({ status, error } = {}) => logShutdownStepBoundary({
    options,
    now,
    shutdownRequestedAt,
    runtimeSessionId,
    step: "CREATE_SHUTDOWN_CONTEXT",
    status,
    startedAt,
    error,
  })
  log({ status: "STARTED" })
  try {
    const result = createShutdownRequestContext({
      options,
      state,
      now,
      runtimeSessionId,
      strategyShutdownCoordinator,
      stopOptions,
      pendingPhaseOperations,
    })
    log({ status: "COMPLETED" })
    return result
  } catch (error) {
    log({
      status: "FAILED",
      error,
    })
    return reportShutdownSetupFailure({
      error,
      state,
      options,
      now,
      runtimeSessionId,
      strategyShutdownCoordinator,
      pendingPhaseOperations,
    })
  }
}

export {
  beginStrategyShutdown,
  createShutdownRequestContext,
  createShutdownRuntime,
  createShutdownContext,
  establishShutdownState,
}
