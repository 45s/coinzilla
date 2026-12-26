/**
 * Performs post-stop delivery, observability and process-lock cleanup.
 * Cleanup ordering and timeout policy remain centralized here.
 */
import {
  logShutdownFailure,
  runShutdownStep,
  summarizeShutdownError,
} from "./shutdown-step-execution.js"

export const DEFAULT_SHUTDOWN_CLEANUP_TIMEOUT_MS = 5_000

export const DEFAULT_OBSERVABILITY_CLEANUP_TIMEOUT_MS = 30_000

export const logSystem = ({ logger,
  message } = {}) => {
  const record = { message }
  if (typeof logger?.system === "function") {
    logger.system(record)
    return
  }
  logger?.info?.(record)
}

async function flushShutdownEventBus({ eventBus } = {}) {
  if (!eventBus) {
    return []
  }
  if (typeof eventBus.flush !== "function") {
    return [new Error("EventBus flush capability is unavailable; shutdown cannot confirm Journal delivery")]
  }
  try {
    const result = await eventBus.flush()
    if (result?.ok === false) {
      return Array.isArray(result.errors) && result.errors.length > 0
        ? result.errors
        : [new Error("EventBus flush failed before Telegram shutdown")]
    }
    if (result?.ok !== true) {
      return [new Error("EventBus flush did not return an explicit success result")]
    }
    return []
  } catch (error) {
    return [error]
  }
}

async function closeTelegramNotifications({
  notifications,
  logger,
  logTelegramNotificationSummary,
} = {}) {
  if (!notifications) {
    return []
  }
  try {
    const closeResult = await notifications.close()
    if (closeResult === false || closeResult?.ok === false) {
      return Array.isArray(closeResult?.errors) && closeResult.errors.length > 0
        ? closeResult.errors
        : [new Error("Telegram notification close was not confirmed")]
    }
    logTelegramNotificationSummary({
      notifications,
      logger,
    })
    return []
  } catch (error) {
    try {
      logger?.error?.({
        message: "Telegram notification shutdown failed.",
        error,
      })
    } catch {
      // Preserve the cleanup error even if diagnostics are unavailable.
    }
    return [error]
  }
}

async function closeProcessLogger({ closeLogger } = {}) {
  if (typeof closeLogger !== "function") {
    return [new Error("Process logger close capability is unavailable")]
  }
  try {
    const closeResult = await closeLogger()
    if (closeResult === false || closeResult?.ok === false) {
      return Array.isArray(closeResult?.errors) && closeResult.errors.length > 0
        ? closeResult.errors
        : [new Error("Process logger close was not confirmed")]
    }
    return []
  } catch (error) {
    return [error]
  }
}

function getProcessLockReleaseErrors(result) {
  const releaseConfirmed = result?.released === true ||
    (result?.released === false && result?.alreadyReleased === true)
  if (result?.ok === true && releaseConfirmed) {
    return []
  }
  if (Array.isArray(result?.errors) && result.errors.length > 0) {
    return result.errors
  }
  return [new Error("Harvester trading process lock release was not explicitly confirmed")]
}

async function releaseProcessLock({ processLock } = {}) {
  if (!processLock) {
    return []
  }
  if (typeof processLock.release !== "function") {
    return [new Error("Harvester process lock release capability is unavailable")]
  }
  try {
    return getProcessLockReleaseErrors(await processLock.release())
  } catch (error) {
    return [error]
  }
}

function getFirstCleanupError({ errors,
  fallbackMessage }) {
  return errors?.[0] ?? new Error(fallbackMessage)
}

async function runRequiredShutdownStep({
  shutdownState,
  shutdownCorrelationId,
  key,
  phase,
  operation,
  timeoutMs,
  fallbackMessage,
  logger,
  setTimeoutFn,
  clearTimeoutFn,
  onFailure,
  fallbackDiagnostics,
}) {
  const result = await runShutdownStep({
    state: shutdownState,
    shutdownCorrelationId,
    key,
    phase,
    operation,
    timeoutMs,
    isSuccess: (errors) => Array.isArray(errors) && errors.length === 0,
    createFailure: (errors) => getFirstCleanupError({
      errors,
      fallbackMessage,
    }),
    setTimeoutFn,
    clearTimeoutFn,
    logger,
    fallbackDiagnostics,
  })
  if (!result.ok) {
    process.exitCode = 1
    if (typeof onFailure === "function") {
      onFailure(result.error)
    } else {
      logShutdownFailure({
        logger,
        phase,
        error: result.error,
      })
    }
    return false
  }
  return true
}

async function runDeliveryCleanupSteps({
  shutdownState,
  shutdownCorrelationId,
  eventBus,
  telegramNotifications,
  logger,
  logTelegramNotificationSummary,
  cleanupTimeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
}) {
  const common = {
    shutdownState,
    shutdownCorrelationId,
    logger,
    setTimeoutFn,
    clearTimeoutFn,
  }
  const eventBusFlushed = await runRequiredShutdownStep({
    ...common,
    key: "event-bus-flush",
    phase: "EVENT_BUS_FLUSH",
    operation: () => flushShutdownEventBus({ eventBus }),
    timeoutMs: cleanupTimeoutMs,
    fallbackMessage: "EventBus flush failed before Telegram shutdown",
  })
  if (!eventBusFlushed) {
    return false
  }
  return runRequiredShutdownStep({
    ...common,
    key: "telegram-close",
    phase: "TELEGRAM_CLOSE",
    operation: () => closeTelegramNotifications({
      notifications: telegramNotifications,
      logger,
      logTelegramNotificationSummary,
    }),
    timeoutMs: cleanupTimeoutMs,
    fallbackMessage: "Telegram notification shutdown failed",
  })
}

async function runObservabilityCleanupSteps({
  shutdownState,
  shutdownCorrelationId,
  journalService,
  eventBus,
  processLock,
  logger,
  closeObservability,
  closeLogger,
  cleanupTimeoutMs,
  observabilityCleanupTimeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
  fallbackDiagnostics,
}) {
  const common = {
    shutdownState,
    shutdownCorrelationId,
    logger,
    setTimeoutFn,
    clearTimeoutFn,
  }
  const observabilityClosed = await runRequiredShutdownStep({
    ...common,
    key: "observability-close",
    phase: "OBSERVABILITY_CLOSE",
    operation: async () => {
      const errors = await closeObservability({
        journalService,
        eventBus,
        processLock,
        deferProcessLockRelease: true,
        allowProcessLockRelease: false,
        logger,
      })
      return Array.isArray(errors)
        ? errors
        : [new Error("Observability cleanup returned an invalid result")]
    },
    timeoutMs: observabilityCleanupTimeoutMs,
    fallbackMessage: "Harvester observability cleanup failed",
  })
  if (!observabilityClosed) {
    return false
  }
  return runRequiredShutdownStep({
    ...common,
    logger: undefined,
    fallbackDiagnostics: fallbackDiagnostics ?? writeShutdownFallbackDiagnostic,
    key: "logger-close",
    phase: "LOGGER_CLOSE",
    operation: () => closeProcessLogger({ closeLogger }),
    timeoutMs: cleanupTimeoutMs,
    fallbackMessage: "Process logger close failed",
  })
}

function writeShutdownFallbackDiagnostic({ diagnosticEvent,
  phase,
  status,
  error,
  shutdownCorrelationId,
  startedAt,
  timeoutMs,
  pendingOperation } = {}) {
  try {
    process.stderr.write(`${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "debug",
      diagnosticArea: "HARVESTER_PROCESS_SHUTDOWN",
      diagnosticEvent,
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownPhase: phase,
      phaseStatus: status,
      ...(startedAt === undefined ? {} : { durationMs: Math.max(0, Date.now() - startedAt) }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(pendingOperation === undefined ? {} : { pendingOperation }),
      ...(error ? { error: summarizeShutdownError(error) } : {}),
    })}\n`)
  } catch {
    // The final process-lock boundary has no open application logger; diagnostics remain best-effort.
  }
}

async function runProcessLockReleaseStep({
  shutdownState,
  shutdownCorrelationId,
  processLock,
  cleanupTimeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
}) {
  return runRequiredShutdownStep({
    shutdownState,
    shutdownCorrelationId,
    key: "process-lock-release",
    phase: "PROCESS_LOCK_RELEASE",
    operation: () => releaseProcessLock({ processLock }),
    timeoutMs: cleanupTimeoutMs,
    fallbackMessage: "Harvester process lock release failed",
    logger: undefined,
    fallbackDiagnostics: writeShutdownFallbackDiagnostic,
    setTimeoutFn,
    clearTimeoutFn,
    onFailure: (error) => {
      try {
        const failureCode = typeof error.code === "string" ? error.code : error.name
        process.stderr.write(`Harvester shutdown incomplete; process lock release failed (${failureCode}).\n`)
      } catch {
        // Stderr is best-effort after the application logger closes.
      }
    },
  })
}

export async function runPostStopResourcesCleanup(dependencies) {
  const deliveryComplete = await runDeliveryCleanupSteps({
    shutdownState: dependencies.shutdownState,
    shutdownCorrelationId: dependencies.runtimeSessionId,
    eventBus: dependencies.eventBus,
    telegramNotifications: dependencies.telegramNotifications,
    logger: dependencies.logger,
    logTelegramNotificationSummary: dependencies.logTelegramNotificationSummary,
    cleanupTimeoutMs: dependencies.cleanupTimeoutMs,
    setTimeoutFn: dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn,
  })
  if (!deliveryComplete) {
    return false
  }
  const observabilityComplete = await runObservabilityCleanupSteps({
    shutdownState: dependencies.shutdownState,
    shutdownCorrelationId: dependencies.runtimeSessionId,
    journalService: dependencies.journalService,
    eventBus: dependencies.eventBus,
    processLock: dependencies.processLock,
    logger: dependencies.logger,
    closeObservability: dependencies.closeObservability,
    closeLogger: dependencies.closeLogger,
    cleanupTimeoutMs: dependencies.cleanupTimeoutMs,
    observabilityCleanupTimeoutMs: dependencies.observabilityCleanupTimeoutMs,
    fallbackDiagnostics: dependencies.fallbackDiagnostics,
    setTimeoutFn: dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn,
  })
  if (!observabilityComplete) {
    return false
  }
  return runProcessLockReleaseStep({
    shutdownState: dependencies.shutdownState,
    shutdownCorrelationId: dependencies.runtimeSessionId,
    processLock: dependencies.processLock,
    cleanupTimeoutMs: dependencies.cleanupTimeoutMs,
    setTimeoutFn: dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn,
  })
}
