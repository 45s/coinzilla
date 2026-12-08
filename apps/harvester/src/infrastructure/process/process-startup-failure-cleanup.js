import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { mapHarvesterStartupFailedData } from "../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { describeProcessError } from "../logging/describe-process-error.js"
import { resolveHarvesterErrorDiagnostic } from "../logging/harvester-error-catalog.js"
import {
  closeObservability,
  getCleanupErrors,
  logTelegramNotificationSummary,
  releaseProcessLock,
  reportObservabilityCleanupErrors,
} from "./process-resource-cleanup.js"

async function flushStartupEventBus({ eventBus, logger } = {}) {
  if (!eventBus) {
    return []
  }
  if (typeof eventBus.flush !== "function") {
    return [new Error("EventBus flush capability is unavailable during startup cleanup")]
  }
  try {
    const result = await eventBus.flush()
    if (result?.ok === true) {
      return []
    }
    const errors = getCleanupErrors({
      result,
      fallbackError: new Error("EventBus flush did not complete successfully during startup cleanup"),
    })
    try {
      logger?.error?.({
        message: "EventBus flush failed during startup cleanup.",
        errors,
      })
    } catch {
      // Startup cleanup diagnostics must not interrupt resource closure.
    }
    return errors
  } catch (error) {
    try {
      logger?.error?.({
        message: "EventBus flush failed during startup cleanup.",
        error,
      })
    } catch {
      // Startup cleanup diagnostics must not interrupt resource closure.
    }
    return [error]
  }
}

async function closeStartupTelegramNotifications({ notifications, logger } = {}) {
  if (!notifications) {
    return []
  }
  if (typeof notifications.close !== "function") {
    return [new Error("Telegram notification close capability is unavailable during startup cleanup")]
  }
  let errors = []
  try {
    const result = await notifications.close()
    if (result === false || result?.ok === false) {
      errors = getCleanupErrors({
        result,
        fallbackError: new Error("Telegram notification close did not complete successfully during startup cleanup"),
      })
    }
  } catch (error) {
    errors = [error]
  }
  if (errors.length > 0) {
    try {
      logger?.error?.({
        message: "Telegram notification cleanup failed during startup failure.",
        errors,
      })
    } catch {
      // Startup cleanup diagnostics must not interrupt resource closure.
    }
  }
  logTelegramNotificationSummary({ notifications,
    logger })
  return errors
}

function resolveStartupFailureDiagnosticCode({ error } = {}) {
  return resolveHarvesterErrorDiagnostic({ errorCode: error?.code })
    ? error.code
    : "HARVESTER_STARTUP_FAILED"
}

function logStartupFailure({ error, logger } = {}) {
  try {
    const errorDetails = describeProcessError(error)
    logger.error({
      message: "startup failed.",
      errorName: errorDetails.name ?? "Error",
      errorCode: resolveStartupFailureDiagnosticCode({ error }),
      causeCode: error?.code,
      errorStage: error?.stage ?? error?.context?.stage,
      errorMessage: errorDetails.message,
      symbol: error?.symbol,
      sourceFilterTypes: error?.constraints?.map((constraint) => constraint.sourceFilterType),
      errorDetails,
    })
  } catch {
    // Logging failure must not hide the original startup failure.
  }
}

async function closeStartupLogger({ closeLogger, logger } = {}) {
  try {
    const result = await closeLogger()
    if (result === false || result?.ok === false) {
      const errors = getCleanupErrors({
        result,
        fallbackError: new Error("Log transport shutdown did not complete successfully"),
      })
      throw new AggregateError(errors, "Log transport shutdown failed during startup cleanup")
    }
    return true
  } catch (error) {
    process.exitCode = 1
    try {
      logger.error({
        message: "log transport shutdown failed.",
        error,
      })
    } catch {
      try {
        process.stderr.write("Harvester startup logger shutdown failed.\n")
      } catch {
        // Logging cleanup failure must not hide the original startup failure.
      }
    }
    return false
  }
}

async function releaseStartupProcessLockAfterLogger({
  cleanupErrors,
  runtimeStartAttempted,
  loggerClosed,
  processLock,
  logger,
} = {}) {
  if (cleanupErrors.length > 0 || runtimeStartAttempted || !loggerClosed) {
    return []
  }
  const errors = await releaseProcessLock({
    processLock,
    allowProcessLockRelease: true,
    journalClosed: true,
    eventBusClosed: true,
    tradingHistoryApiClosed: true,
    databaseClosed: true,
  })
  if (errors.length > 0) {
    process.exitCode = 1
    reportObservabilityCleanupErrors({
      errors,
      logger,
    })
  }
  return errors
}

async function cleanupProcessStartupFailure({ error, options, resources } = {}) {
  const { logger, closeLogger } = options
  publishLifecycleEvent({
    eventPublisher: resources.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.STARTUP_FAILED,
    dataResult: mapHarvesterStartupFailedData({ stage: "process-startup",
      error }),
  })
  const startupFlushErrors = await flushStartupEventBus({
    eventBus: resources.eventBus,
    logger,
  })
  const startupTelegramErrors = await closeStartupTelegramNotifications({
    notifications: resources.telegramNotifications,
    logger,
  })
  const observabilityErrors = await closeObservability({
    journalService: resources.journalService,
    eventBus: resources.eventBus,
    processLock: resources.processLock,
    orderHistoryPersistence: resources.orderHistoryPersistence,
    tradingHistoryApi: resources.tradingHistoryApi,
    allowProcessLockRelease: false,
    deferProcessLockRelease: true,
    logger,
  })
  const cleanupErrors = [
    ...startupFlushErrors,
    ...startupTelegramErrors,
    ...observabilityErrors,
  ]
  if (cleanupErrors.length > 0) {
    process.exitCode = 1
  }
  logStartupFailure({ error,
    logger })
  const loggerClosed = await closeStartupLogger({ closeLogger,
    logger })
  await releaseStartupProcessLockAfterLogger({
    cleanupErrors,
    runtimeStartAttempted: resources.runtimeStartAttempted,
    loggerClosed,
    processLock: resources.processLock,
    logger,
  })
  process.exitCode = 1
}

export {
  cleanupProcessStartupFailure,
  closeStartupLogger,
  flushStartupEventBus,
  releaseStartupProcessLockAfterLogger,
}