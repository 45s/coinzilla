import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { mapHarvesterStoppedData } from "../../application/events/lifecycle-event-dtos.js"

const DEFAULT_SHUTDOWN_CLEANUP_TIMEOUT_MS = 5_000
const DEFAULT_OBSERVABILITY_CLEANUP_TIMEOUT_MS = 30_000
const DEFAULT_RUNTIME_STOP_TIMEOUT_MS = 720_000
const DEFAULT_SHUTDOWN_PROCESS_HOLD_INTERVAL_MS = 60_000

const logSystem = ({ logger,
  message } = {}) => {
  const record = { message }
  if (typeof logger?.system === "function") {
    logger.system(record)
    return
  }
  logger?.info?.(record)
}

function createShutdownProcessHold({
  setIntervalFn = ({ callback,
    intervalMs }) => setInterval(callback, intervalMs),
  clearIntervalFn = clearInterval,
} = {}) {
  const handle = setIntervalFn({
    callback: () => {},
    intervalMs: DEFAULT_SHUTDOWN_PROCESS_HOLD_INTERVAL_MS,
  })
  let released = false
  return () => {
    if (released) {
      return
    }
    clearIntervalFn(handle)
    released = true
  }
}

function createShutdownTimeoutError({ phase,
  timeoutMs } = {}) {
  const error = new Error(`Harvester shutdown ${phase} exceeded its ${timeoutMs}ms deadline`)
  error.code = "HARVESTER_SHUTDOWN_STEP_TIMEOUT"
  error.phase = phase
  error.status = "TIMED_OUT"
  error.pendingOperation = true
  error.timeoutMs = timeoutMs
  return error
}

function assertShutdownTimeout({
  phase,
  timeoutMs,
}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError(`Harvester shutdown ${phase} timeout must be a positive safe integer`)
  }
}

async function waitForShutdownStep({ promise,
  phase,
  timeoutMs,
  setTimeoutFn,
  clearTimeoutFn }) {
  assertShutdownTimeout({
    phase,
    timeoutMs,
  })
  let timeoutHandle
  const timeoutPromise = new Promise((resolve) => {
    timeoutHandle = setTimeoutFn(() => resolve({
      status: "timed_out",
      error: createShutdownTimeoutError({
        phase,
        timeoutMs,
      }),
    }), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeoutFn(timeoutHandle)
    }
  }
}

function getOrStartShutdownStepPromise({
  state,
  key,
  operation,
  isSuccess,
  createFailure,
}) {
  const existing = state.get(key)
  if (existing?.status === "pending") {
    return existing.promise
  }
  const trackedPromise = Promise.resolve()
    .then(operation)
    .then((value) => {
      if (isSuccess(value)) {
        state.set(key, {
          status: "completed",
          value,
        })
        return {
          status: "completed",
          value,
        }
      }
      state.delete(key)
      return {
        status: "failed",
        error: createFailure(value),
        value,
      }
    }, (error) => {
      state.delete(key)
      return {
        status: "failed",
        error,
      }
    })
  state.set(key, {
    status: "pending",
    promise: trackedPromise,
  })
  return trackedPromise
}

function summarizeShutdownDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object") {
    return {}
  }
  return {
    shutdownDiagnostics: {
      strategyBlockerCount: Array.isArray(diagnostics.strategyBlockers)
        ? diagnostics.strategyBlockers.length
        : 0,
      pendingOperationCount: Array.isArray(diagnostics.pendingOperations)
        ? diagnostics.pendingOperations.length
        : 0,
    },
  }
}

function summarizeShutdownError({ error, depth = 0 } = {}) {
  if (!error || depth > 3) {
    return undefined
  }
  return {
    name: error.name ?? "Error",
    code: typeof error.code === "string" ? error.code : null,
    phase: typeof error.phase === "string" ? error.phase : null,
    status: typeof error.status === "string" ? error.status : null,
    pendingOperation: error.pendingOperation === true,
    ...(Number.isFinite(error.timeoutMs) ? { timeoutMs: error.timeoutMs } : {}),
    ...(Number.isFinite(error.elapsedMs) ? { elapsedMs: error.elapsedMs } : {}),
    ...summarizeShutdownDiagnostics(error.shutdownDiagnostics),
    ...(error.cause ? {
      cause: summarizeShutdownError({
        error: error.cause,
        depth: depth + 1,
      }),
    } : {}),
  }
}

function logShutdownDebug({ logger,
  shutdownCorrelationId,
  diagnosticEvent,
  phase,
  status,
  startedAt,
  timeoutMs,
  pendingOperation,
  error,
  reason } = {}) {
  try {
    logger?.debug?.({
      message: "Harvester process shutdown diagnostic",
      diagnosticArea: "HARVESTER_PROCESS_SHUTDOWN",
      diagnosticEvent,
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownPhase: phase,
      phaseStatus: status,
      ...(startedAt === undefined ? {} : {
        durationMs: Math.max(0, Date.now() - startedAt),
      }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(pendingOperation === undefined ? {} : { pendingOperation }),
      ...(reason === undefined ? {} : { shutdownReason: reason }),
      ...(error ? { error: summarizeShutdownError({ error }) } : {}),
    })
  } catch {
    // A diagnostic failure must never change process cleanup or lock safety.
  }
}

function emitShutdownStepDiagnostic({
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  diagnosticEvent,
  phase,
  status,
  startedAt,
  timeoutMs,
  pendingOperation,
  error,
} = {}) {
  if (typeof logger?.debug === "function") {
    logShutdownDebug({
      logger,
      shutdownCorrelationId,
      diagnosticEvent,
      phase,
      status,
      startedAt,
      timeoutMs,
      pendingOperation,
      error,
    })
    return
  }
  try {
    fallbackDiagnostics?.({
      diagnosticEvent,
      phase,
      status,
      error,
      shutdownCorrelationId,
      startedAt,
      timeoutMs,
      pendingOperation,
    })
  } catch {
    // Fallback diagnostics must not interrupt cleanup or late settlement handling.
  }
}

function logPendingShutdownStepSettlement({
  trackedPromise,
  phase,
  timeoutMs,
  startedAt,
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
} = {}) {
  trackedPromise.then((settlement) => emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_PENDING_OPERATION_SETTLED",
    phase,
    status: settlement.status === "completed" ? "COMPLETED" : "FAILED",
    startedAt,
    timeoutMs,
    pendingOperation: false,
    error: settlement.error,
  }))
}

function resolveTrackedShutdownStepOutcome(options = {}) {
  const {
    outcome,
    phase,
    timeoutMs,
    startedAt,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
  } = options
  if (outcome.status === "timed_out") {
    emitShutdownStepDiagnostic({
      logger,
      fallbackDiagnostics,
      shutdownCorrelationId,
      diagnosticEvent: "STEP_TIMED_OUT",
      phase,
      status: "TIMED_OUT",
      startedAt,
      timeoutMs,
      pendingOperation: true,
      error: outcome.error,
    })
    logPendingShutdownStepSettlement(options)
    return {
      ok: false,
      error: outcome.error,
    }
  }
  const failed = outcome.status === "failed"
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: failed ? "STEP_FAILED" : "STEP_COMPLETED",
    phase,
    status: failed ? "FAILED" : "COMPLETED",
    startedAt,
    timeoutMs,
    error: outcome.error,
  })
  return failed
    ? {
      ok: false,
      error: outcome.error,
    }
    : {
      ok: true,
      value: outcome.value,
    }
}

async function awaitTrackedShutdownStep(options = {}) {
  const outcome = await waitForShutdownStep({
    promise: options.trackedPromise,
    phase: options.phase,
    timeoutMs: options.timeoutMs,
    setTimeoutFn: options.setTimeoutFn,
    clearTimeoutFn: options.clearTimeoutFn,
  })
  return resolveTrackedShutdownStepOutcome({
    ...options,
    outcome,
  })
}

function emitShutdownStepStarted({ logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  phase,
  startedAt,
  timeoutMs } = {}) {
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_STARTED",
    phase,
    status: "STARTED",
    startedAt,
    timeoutMs,
  })
}

function getCompletedShutdownStep({ state,
  key,
  logger,
  fallbackDiagnostics,
  shutdownCorrelationId,
  phase,
  startedAt,
  timeoutMs } = {}) {
  const existing = state.get(key)
  if (existing?.status !== "completed") {
    return null
  }
  emitShutdownStepDiagnostic({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    diagnosticEvent: "STEP_ALREADY_COMPLETED",
    phase,
    status: "COMPLETED",
    startedAt,
    timeoutMs,
  })
  return {
    ok: true,
    value: existing.value,
  }
}

async function runShutdownStep({
  state,
  shutdownCorrelationId,
  key,
  phase,
  operation,
  timeoutMs,
  isSuccess,
  createFailure,
  setTimeoutFn,
  clearTimeoutFn,
  logger,
  fallbackDiagnostics,
}) {
  const startedAt = Date.now()
  emitShutdownStepStarted({
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    phase,
    startedAt,
    timeoutMs,
  })
  const completed = getCompletedShutdownStep({
    state,
    key,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
    phase,
    startedAt,
    timeoutMs,
  })
  if (completed) {
    return completed
  }
  const trackedPromise = getOrStartShutdownStepPromise({
    state,
    key,
    operation,
    isSuccess,
    createFailure,
  })
  return awaitTrackedShutdownStep({
    trackedPromise,
    phase,
    timeoutMs,
    setTimeoutFn,
    clearTimeoutFn,
    startedAt,
    logger,
    fallbackDiagnostics,
    shutdownCorrelationId,
  })
}

function logShutdownFailure({ logger,
  phase,
  error } = {}) {
  process.exitCode = 1
  try {
    logger?.error?.({
      message: "Harvester shutdown is incomplete; process lock remains held.",
      shutdownPhase: phase,
      error,
      shutdownDiagnostics: error?.shutdownDiagnostics,
    })
  } catch {
    // A failed diagnostic must not weaken the process-lock safety barrier.
  }
}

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

function getStoppedEventPrerequisiteError({
  publisherAvailable,
  journalAvailable,
  journalFlushAvailable,
  durableProcessStopAcknowledged,
}) {
  if (durableProcessStopAcknowledged === true) {
    return null
  }
  if (publisherAvailable && journalAvailable && journalFlushAvailable) {
    return null
  }
  return new Error(
    "A durable PROCESS_STOPPED fact or an enabled Journal-backed STOPPED acknowledgement is required before process cleanup",
  )
}

function publishStoppedEvent({ eventPublisher,
  reason }) {
  try {
    return publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.STOPPED,
      dataResult: mapHarvesterStoppedData({
        reason,
        outcome: "success",
      }),
    })
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

function handleStoppedEventPublicationFailure({
  publication,
  durableProcessStopAcknowledged,
  logger,
}) {
  if (publication?.ok === true) {
    return null
  }
  const error = publication?.errors?.[0] ??
    new Error("STOPPED lifecycle event publication was not confirmed")
  if (durableProcessStopAcknowledged !== true) {
    return error
  }
  try {
    logger?.warn?.({
      message: "Durable PROCESS_STOPPED was confirmed, but the non-durable STOPPED notification was rejected.",
      errors: publication?.errors,
    })
  } catch {
    // A diagnostic failure cannot invalidate the durable PROCESS_STOPPED acknowledgement.
  }
  return null
}

function publishStoppedLifecycleEvent({
  shutdownState,
  eventPublisher,
  journalService,
  eventBus,
  reason,
  logger,
  durableProcessStopAcknowledged,
}) {
  if (shutdownState.has("stopped-event")) {
    return { ok: true }
  }
  const publisherAvailable = typeof eventPublisher?.publish === "function"
  const journalAvailable = journalService?.status?.enabled === true
  const journalFlushAvailable = typeof eventBus?.flush === "function"
  const prerequisiteError = getStoppedEventPrerequisiteError({
    publisherAvailable,
    journalAvailable,
    journalFlushAvailable,
    durableProcessStopAcknowledged,
  })
  if (prerequisiteError) {
    return {
      ok: false,
      error: prerequisiteError,
    }
  }
  if (!publisherAvailable) {
    try {
      logger?.warn?.({
        message: "Durable PROCESS_STOPPED was confirmed, but the STOPPED notification publisher is unavailable.",
      })
    } catch {
      // A diagnostic failure cannot invalidate the durable PROCESS_STOPPED acknowledgement.
    }
    shutdownState.set("stopped-event", { status: "completed" })
    return { ok: true }
  }
  const publication = publishStoppedEvent({
    eventPublisher,
    reason,
  })
  const publicationError = handleStoppedEventPublicationFailure({
    publication,
    durableProcessStopAcknowledged,
    logger,
  })
  if (publicationError) {
    return {
      ok: false,
      error: publicationError,
    }
  }
  shutdownState.set("stopped-event", { status: "completed" })
  return { ok: true }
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

async function runPostStopResourcesCleanup(dependencies) {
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
