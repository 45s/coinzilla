import {
  createShutdownProcessHold,
  logShutdownDebug,
  logShutdownFailure,
  runShutdownStep,
} from "./shutdown-step-execution.js"
import { logSystem, runPostStopResourcesCleanup, DEFAULT_SHUTDOWN_CLEANUP_TIMEOUT_MS, DEFAULT_OBSERVABILITY_CLEANUP_TIMEOUT_MS } from "./harvester-shutdown-cleanup.js"
import { publishStoppedLifecycleEvent } from "./harvester-shutdown-events.js"

const DEFAULT_RUNTIME_STOP_TIMEOUT_MS = 720_000

async function stopRuntimeForShutdown({ runtime,
  logger,
  shutdownState } = {}) {
  let stopResult
  try {
    stopResult = await runtime.stop()
  } catch (error) {
    return {
      runtimeStopped: false,
      error,
    }
  }
  const runtimeStopped = stopResult?.ok === true && stopResult.status === "STOPPED"
  if (!runtimeStopped) {
    return {
      runtimeStopped: false,
      error: stopResult?.errors?.[0] ??
        new Error("Harvester runtime stop did not confirm shutdown"),
    }
  }
  const durableProcessStopAcknowledged =
    stopResult.data?.durableProcessStopAcknowledged === true
  shutdownState?.set("durable-process-stop-acknowledgement", {
    status: "completed",
    value: durableProcessStopAcknowledged,
  })
  try {
    logSystem({
      logger,
      message: "Harvester runtime stopped; process cleanup pending.",
    })
  } catch {
    // A diagnostic failure cannot invalidate the durable STOPPED acknowledgement.
  }
  return {
    runtimeStopped: true,
    durableProcessStopAcknowledged,
  }
}
async function runRuntimeStopStep({
  shutdownState,
  shutdownCorrelationId,
  runtime,
  logger,
  runtimeStopTimeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
  fallbackDiagnostics,
}) {
  const result = await runShutdownStep({
    state: shutdownState,
    shutdownCorrelationId,
    key: "runtime-stop",
    phase: "RUNTIME_STOP",
    operation: () => stopRuntimeForShutdown({
      runtime,
      logger,
      shutdownState,
    }),
    timeoutMs: runtimeStopTimeoutMs,
    isSuccess: (value) => value?.runtimeStopped === true,
    createFailure: (value) => value?.error ??
      new Error("Harvester runtime stop did not confirm shutdown"),
    setTimeoutFn,
    clearTimeoutFn,
    logger,
    fallbackDiagnostics,
  })
  if (!result.ok) {
    logShutdownFailure({
      logger,
      phase: "RUNTIME_STOP",
      error: result.error,
    })
  }
  return result
}

async function runPostStopCleanup(dependencies) {
  const stoppedEventResult = publishStoppedLifecycleEvent({
    shutdownState: dependencies.shutdownState,
    eventPublisher: dependencies.eventPublisher,
    reason: dependencies.reason,
    runtimeSessionId: dependencies.runtimeSessionId,
    journalService: dependencies.journalService,
    eventBus: dependencies.eventBus,
    logger: dependencies.logger,
    durableProcessStopAcknowledged:
      dependencies.shutdownState.get("durable-process-stop-acknowledgement")?.value === true,
  })
  if (stoppedEventResult.ok !== true) {
    process.exitCode = 1
    logShutdownFailure({
      logger: dependencies.logger,
      phase: "STOPPED_EVENT",
      error: stoppedEventResult.error,
    })
    return false
  }
  return runPostStopResourcesCleanup(dependencies)
}

function createRuntimeStopOptions(dependencies = {}) {
  return {
    shutdownState: dependencies.shutdownState,
    shutdownCorrelationId: dependencies.runtimeSessionId,
    runtime: dependencies.runtime,
    logger: dependencies.logger,
    runtimeStopTimeoutMs: dependencies.runtimeStopTimeoutMs === undefined
      ? DEFAULT_RUNTIME_STOP_TIMEOUT_MS
      : dependencies.runtimeStopTimeoutMs,
    setTimeoutFn: dependencies.setTimeoutFn === undefined ? setTimeout : dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn === undefined ? clearTimeout : dependencies.clearTimeoutFn,
    fallbackDiagnostics: dependencies.fallbackDiagnostics,
  }
}

function createPostStopCleanupOptions(dependencies = {}) {
  return {
    shutdownState: dependencies.shutdownState,
    runtimeSessionId: dependencies.runtimeSessionId,
    eventPublisher: dependencies.eventPublisher,
    reason: dependencies.reason,
    eventBus: dependencies.eventBus,
    telegramNotifications: dependencies.telegramNotifications,
    journalService: dependencies.journalService,
    processLock: dependencies.processLock,
    logger: dependencies.logger,
    closeLogger: dependencies.closeLogger,
    closeObservability: dependencies.closeObservability,
    logTelegramNotificationSummary: dependencies.logTelegramNotificationSummary,
    cleanupTimeoutMs: dependencies.cleanupTimeoutMs === undefined
      ? DEFAULT_SHUTDOWN_CLEANUP_TIMEOUT_MS
      : dependencies.cleanupTimeoutMs,
    observabilityCleanupTimeoutMs: dependencies.observabilityCleanupTimeoutMs === undefined
      ? DEFAULT_OBSERVABILITY_CLEANUP_TIMEOUT_MS
      : dependencies.observabilityCleanupTimeoutMs,
    setTimeoutFn: dependencies.setTimeoutFn ?? setTimeout,
    clearTimeoutFn: dependencies.clearTimeoutFn ?? clearTimeout,
    fallbackDiagnostics: dependencies.fallbackDiagnostics,
  }
}

async function runRuntimeShutdown(dependencies = {}) {
  const stopResult = await runRuntimeStopStep(createRuntimeStopOptions(dependencies))
  if (!stopResult.ok) {
    return {
      runtimeStopped: false,
      shutdownComplete: false,
    }
  }
  const shutdownComplete = await runPostStopCleanup(
    createPostStopCleanupOptions(dependencies),
  )
  return {
    runtimeStopped: true,
    shutdownComplete,
  }
}
function createShutdownProcessHoldController({ dependencies } = {}) {
  let release
  function ensureActive() {
    if (release) {
      logShutdownDebug({
        logger: dependencies.logger,
        shutdownCorrelationId: dependencies.runtimeSessionId,
        diagnosticEvent: "PROCESS_HOLD_ALREADY_ACTIVE",
        phase: "PROCESS_HOLD",
        status: "ACTIVE",
      })
      return
    }
    release = createShutdownProcessHold({
      setIntervalFn: dependencies.setIntervalFn,
      clearIntervalFn: dependencies.clearIntervalFn,
    })
    logShutdownDebug({
      logger: dependencies.logger,
      shutdownCorrelationId: dependencies.runtimeSessionId,
      diagnosticEvent: "PROCESS_HOLD_ACQUIRED",
      phase: "PROCESS_HOLD",
      status: "ACTIVE",
    })
  }
  function releaseAfterSuccessfulShutdown() {
    release?.()
    release = undefined
    logShutdownDebug({
      logger: dependencies.logger,
      shutdownCorrelationId: dependencies.runtimeSessionId,
      diagnosticEvent: "PROCESS_HOLD_RELEASED",
      phase: "PROCESS_HOLD",
      status: "COMPLETED",
    })
  }
  return Object.freeze({
    ensureActive,
    releaseAfterSuccessfulShutdown,
  })
}

function logProcessShutdownDiagnostic(...args) {
  const [dependencies, options = {}] = args
  logShutdownDebug({
    logger: dependencies?.logger,
    shutdownCorrelationId: dependencies?.runtimeSessionId,
    ...options,
  })
}

function startRuntimeShutdownAttempt({ dependencies, shutdownState, processHold, state, reason } = {}) {
  state.shutdownPromise = runRuntimeShutdown({
    ...dependencies,
    shutdownState,
    reason,
  })
    .then(({ runtimeStopped, shutdownComplete }) => {
      logProcessShutdownDiagnostic(dependencies, {
        diagnosticEvent: "SHUTDOWN_ATTEMPT_SETTLED",
        phase: "PROCESS_SHUTDOWN",
        status: runtimeStopped && shutdownComplete ? "COMPLETED" : "FAILED",
      })
      if (!runtimeStopped || !shutdownComplete) {
        state.shutdownFailureObserved = true
        logProcessShutdownDiagnostic(dependencies, {
          diagnosticEvent: "SHUTDOWN_RETRY_REQUIRED",
          phase: "PROCESS_SHUTDOWN",
          status: "PENDING",
          pendingOperation: true,
        })
        processHold.ensureActive()
        state.shutdownPromise = undefined
        return
      }
      processHold.releaseAfterSuccessfulShutdown()
      if (state.shutdownFailureObserved && process.exitCode === 1) {
        process.exitCode = state.shutdownInitialExitCode
      }
      state.shutdownFailureObserved = false
    })
    .catch((error) => {
      state.shutdownFailureObserved = true
      logProcessShutdownDiagnostic(dependencies, {
        diagnosticEvent: "SHUTDOWN_ATTEMPT_REJECTED",
        phase: "PROCESS_SHUTDOWN",
        status: "FAILED",
        error,
      })
      process.exitCode = 1
      try {
        dependencies.logger?.error?.({
          message: "Unexpected process shutdown failure; shutdown completion remains unconfirmed.",
          error,
        })
      } catch {
        // The process must retain its runtime resources when shutdown is unproven.
      }
      processHold.ensureActive()
      state.shutdownPromise = undefined
    })
  return state.shutdownPromise
}

/**
 * Create an idempotent signal-shutdown handler for a started Harvester runtime.
 *
 * @param {object} dependencies - Runtime resources and cleanup collaborators.
 * @returns {(reason: string) => Promise<void>} Shared shutdown operation.
 */
export function createRuntimeShutdownHandler(dependencies = {}) {
  const state = {
    shutdownPromise: undefined,
    shutdownFailureObserved: false,
    shutdownInitialExitCode: undefined,
    shutdownStarted: false,
  }
  const shutdownState = new Map()
  const processHold = createShutdownProcessHoldController({ dependencies })
  return (reason) => {
    logProcessShutdownDiagnostic(dependencies, {
      diagnosticEvent: "SIGNAL_RECEIVED",
      phase: "PROCESS_SIGNAL",
      status: "STARTED",
      reason,
    })
    if (state.shutdownPromise) {
      logProcessShutdownDiagnostic(dependencies, {
        diagnosticEvent: "DUPLICATE_SIGNAL_JOINED",
        phase: "PROCESS_SIGNAL",
        status: "PENDING",
      })
      return state.shutdownPromise
    }
    if (!state.shutdownStarted) {
      state.shutdownStarted = true
      state.shutdownInitialExitCode = process.exitCode
    }
    logProcessShutdownDiagnostic(dependencies, {
      diagnosticEvent: "SHUTDOWN_ATTEMPT_STARTED",
      phase: "PROCESS_SHUTDOWN",
      status: "STARTED",
    })
    processHold.ensureActive()
    return startRuntimeShutdownAttempt({
      dependencies,
      shutdownState,
      processHold,
      state,
      reason,
    })
  }
}
