import { createPhaseRunner, DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS } from "./phases/create-phase-runner.js"
import { createShutdownDiagnostics } from "./diagnostics/shutdown-diagnostics.js"
import { logShutdownStep } from "./diagnostics/shutdown-phase-logger.js"
import { proveStrategySafety } from "./lifecycle/prove-strategy-safety.js"
import {
  quiesceMarketIntakeForClosing,
  stopMarketIntakeAfterClosing,
} from "./lifecycle/quiesce-market-intake.js"
import { stopUserDataAfterMarketIntake } from "./lifecycle/drain-user-data.js"
import { flushJournalAndReproveIfNeeded } from "./lifecycle/flush-journal.js"
import {
  buildCleanupErrors,
  disconnectBroker,
  finalizeShutdown,
  stopOperatorControlAfterSafety,
} from "./lifecycle/finalize-shutdown.js"
import {
  createFailureRecorder,
  createShutdownContext,
  establishShutdownState,
} from "./lifecycle/begin-shutdown.js"
async function runLifecycleStep(context, step, operation) {
  const startedAt = context.now()
  const log = (status, error) => logShutdownStep({
    logger: context.logger,
    now: context.now,
    shutdownRequestedAt: context.shutdownRequestedAt,
    shutdownCorrelationId: context.shutdownCorrelationId,
    step,
    status,
    startedAt,
    error,
  })
  log("STARTED")
  try {
    const result = await operation()
    log("COMPLETED")
    return result
  } catch (error) {
    log("FAILED", error)
    throw error
  }
}

async function runShutdownLifecycle(context) {
  await runLifecycleStep(context, "PROVE_STRATEGY_SAFETY", () => proveStrategySafety(context))
  await runLifecycleStep(context, "QUIESCE_MARKET_INTAKE", () => quiesceMarketIntakeForClosing(context))
  await runLifecycleStep(context, "STOP_MARKET_INTAKE", () => stopMarketIntakeAfterClosing(context))
  await runLifecycleStep(context, "STOP_USER_DATA_INTAKE", () => stopUserDataAfterMarketIntake(context))
  await runLifecycleStep(context, "FLUSH_JOURNAL", () => flushJournalAndReproveIfNeeded(context))
  await runLifecycleStep(context, "STOP_OPERATOR_CONTROL", () => stopOperatorControlAfterSafety(context))
  await runLifecycleStep(context, "DISCONNECT_BROKER", () => disconnectBroker(context))
  await runLifecycleStep(context, "FINALIZE_SHUTDOWN", () => {
    finalizeShutdown({
      context,
      cleanupErrors: buildCleanupErrors(context),
    })
    if (context.state.status !== "STOPPED") {
      throw new Error("Harvester shutdown did not reach the STOPPED terminal state")
    }
    return { ok: true, status: "STOPPED" }
  })
  return { ok: true, status: "STOPPED" }
}

export { runShutdownLifecycle }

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
function createStopHandler({ options, state, now, runtimeSessionId, strategyShutdownCoordinator } = {}) {
  let shutdownPromise
  const pendingPhaseOperations = new Map()
  return function stop(stopOptions = {}) {
    if (shutdownPromise) {
      return shutdownPromise
    }
    const shutdownRequestedAt = now()
    const logStep = (step, status, startedAt, error) => logShutdownStep({
      logger: options.logger,
      now,
      shutdownRequestedAt,
      shutdownCorrelationId: runtimeSessionId ?? null,
      step,
      status,
      startedAt,
      error,
    })
    const beginStartedAt = now()
    logStep("BEGIN_SHUTDOWN", "STARTED", beginStartedAt)
    try {
      strategyShutdownCoordinator.beginShutdown()
      logStep("BEGIN_SHUTDOWN", "COMPLETED", beginStartedAt)
    } catch (error) {
      logStep("BEGIN_SHUTDOWN", "FAILED", beginStartedAt, error)
      shutdownPromise = Promise.reject(error).catch((failure) => {
        shutdownPromise = undefined
        return reportShutdownSetupFailure({
          error: failure,
          state,
          options,
          now,
          runtimeSessionId,
          strategyShutdownCoordinator,
          pendingPhaseOperations,
        })
      })
      return shutdownPromise
    }

    const contextStartedAt = now()
    logStep("CREATE_SHUTDOWN_CONTEXT", "STARTED", contextStartedAt)
    try {
      const { context, phaseRunner, shutdownRequestedAt: contextShutdownRequestedAt } = createShutdownRequestContext({
        options,
        state,
        now,
        runtimeSessionId,
        strategyShutdownCoordinator,
        stopOptions,
        pendingPhaseOperations,
      })
      logStep("CREATE_SHUTDOWN_CONTEXT", "COMPLETED", contextStartedAt)
      shutdownPromise = runShutdownLifecycle(context).catch((error) => {
        shutdownPromise = undefined
        return reportShutdownFailure({
          error,
          context,
          state,
          options,
          phaseRunner,
          shutdownRequestedAt: contextShutdownRequestedAt,
          now,
        })
      })
    } catch (error) {
      logStep("CREATE_SHUTDOWN_CONTEXT", "FAILED", contextStartedAt, error)
      shutdownPromise = Promise.reject(error).catch((failure) => {
        shutdownPromise = undefined
        return reportShutdownSetupFailure({
          error: failure,
          state,
          options,
          now,
          runtimeSessionId,
          strategyShutdownCoordinator,
          pendingPhaseOperations,
        })
      })
    }
    return shutdownPromise
  }
}
export { createStopHandler }
