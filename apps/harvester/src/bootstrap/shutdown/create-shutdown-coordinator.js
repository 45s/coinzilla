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
async function runLifecycleStep({ context, step, operation } = {}) {
  const startedAt = context.now()
  const log = ({ status, error } = {}) => logShutdownStep({
    logger: context.logger,
    now: context.now,
    shutdownRequestedAt: context.shutdownRequestedAt,
    shutdownCorrelationId: context.shutdownCorrelationId,
    step,
    status,
    startedAt,
    error,
  })
  log({ status: "STARTED" })
  try {
    const result = await operation()
    log({ status: "COMPLETED" })
    return result
  } catch (error) {
    log({
      status: "FAILED",
      error,
    })
    throw error
  }
}

async function runShutdownLifecycle(context) {
  await runLifecycleStep({
    context,
    step: "PROVE_STRATEGY_SAFETY",
    operation: () => proveStrategySafety(context),
  })
  await runLifecycleStep({
    context,
    step: "QUIESCE_MARKET_INTAKE",
    operation: () => quiesceMarketIntakeForClosing(context),
  })
  await runLifecycleStep({
    context,
    step: "STOP_MARKET_INTAKE",
    operation: () => stopMarketIntakeAfterClosing(context),
  })
  await runLifecycleStep({
    context,
    step: "STOP_USER_DATA_INTAKE",
    operation: () => stopUserDataAfterMarketIntake(context),
  })
  await runLifecycleStep({
    context,
    step: "FLUSH_JOURNAL",
    operation: () => flushJournalAndReproveIfNeeded(context),
  })
  await runLifecycleStep({
    context,
    step: "STOP_OPERATOR_CONTROL",
    operation: () => stopOperatorControlAfterSafety(context),
  })
  await runLifecycleStep({
    context,
    step: "DISCONNECT_BROKER",
    operation: () => disconnectBroker(context),
  })
  await runLifecycleStep({
    context,
    step: "FINALIZE_SHUTDOWN",
    operation: () => {
      finalizeShutdown({
        context,
        cleanupErrors: buildCleanupErrors(context),
      })
      if (context.state.status !== "STOPPED") {
        throw new Error("Harvester shutdown did not reach the STOPPED terminal state")
      }
      return {
        ok: true,
        status: "STOPPED",
      }
    },
  })
  return {
    ok: true,
    status: "STOPPED",
  }
}
export { runShutdownLifecycle }

async function executeShutdownRuntime({
  context,
  state,
  options,
  phaseRunner,
  shutdownRequestedAt,
  now,
} = {}) {
  try {
    return await runShutdownLifecycle(context)
  } catch (error) {
    return reportShutdownFailure({
      error,
      context,
      state,
      options,
      phaseRunner,
      shutdownRequestedAt,
      now,
    })
  }
}

async function startShutdown({
  options,
  state,
  now,
  runtimeSessionId,
  strategyShutdownCoordinator,
  stopOptions,
  pendingPhaseOperations,
} = {}) {
  const shutdownRequestedAt = now()
  beginStrategyShutdown({
    options,
    now,
    shutdownRequestedAt,
    runtimeSessionId,
    strategyShutdownCoordinator,
    state,
    pendingPhaseOperations,
  })
  const {
    context,
    phaseRunner,
    shutdownRequestedAt: contextShutdownRequestedAt,
  } = createShutdownRuntime({
    options,
    state,
    now,
    runtimeSessionId,
    strategyShutdownCoordinator,
    stopOptions,
    pendingPhaseOperations,
    shutdownRequestedAt,
  })
  return executeShutdownRuntime({
    context,
    state,
    options,
    phaseRunner,
    shutdownRequestedAt: contextShutdownRequestedAt,
    now,
  })
}

function createStopHandler(dependencies = {}) {
  let shutdownPromise
  const pendingPhaseOperations = new Map()
  return function stop(stopOptions = {}) {
    if (shutdownPromise) {
      return shutdownPromise
    }
    shutdownPromise = startShutdown({
      ...dependencies,
      stopOptions,
      pendingPhaseOperations,
    }).catch((error) => {
      shutdownPromise = undefined
      throw error
    })
    return shutdownPromise
  }
}
export { createStopHandler }
