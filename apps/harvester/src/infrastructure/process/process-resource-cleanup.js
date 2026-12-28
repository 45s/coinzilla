import { closeHarvesterPersistence } from "../../persistence/infrastructure/close-harvester-persistence.js"
import { prepareOptionalJournal } from "../../journal/infrastructure/prepare-optional-journal.js"

const EVENT_BUS_CLOSE_TIMEOUT_MS = 5000

function logSystem({ logger, message } = {}) {
  if (typeof logger?.system === "function") {
    logger.system(message)
    return
  }
  logger?.info?.(message)
}

function logTelegramNotificationSummary({ notifications, logger } = {}) {
  if (typeof notifications?.getDiagnostics !== "function") {return}
  try {
    logger?.info?.({
      message: "Telegram notification delivery summary",
      ...notifications.getDiagnostics(),
    })
  } catch {
    // Optional delivery diagnostics must never affect process shutdown.
  }
}

function classifyJournalFlushFailure({ status } = {}) {
  if (status?.writeFailed === true) {
    return {
      category: "DURABILITY",
      stage: "JOURNAL_WRITE_FAILURE",
      retryable: false,
    }
  }
  if (
    status?.started === true &&
    status?.closed === false &&
    status?.writeFailed === false &&
    status?.writeErrorCount === 0
  ) {
    return {
      category: "DURABILITY",
      stage: "JOURNAL_FLUSH_FAILURE",
      retryable: true,
    }
  }
  return {
    category: "DURABILITY",
    stage: "JOURNAL_FLUSH_UNCLASSIFIED",
    retryable: false,
  }
}

function createDefaultJournalService({ eventBus, logger, processIdentity }) {
  return prepareOptionalJournal({ eventBus,
    logger,
    processIdentity })
}

function getCleanupErrors({ result, fallbackError } = {}) {
  return Array.isArray(result?.errors) && result.errors.length > 0
    ? result.errors
    : [fallbackError]
}

function isProcessLockReleaseConfirmed(result) {
  return result?.ok === true && (
    result?.released === true ||
    (result?.released === false && result?.alreadyReleased === true)
  )
}

async function closeJournalService({ journalService } = {}) {
  const errors = []
  let journalClosed = !journalService

  if (typeof journalService?.close === "function") {
    try {
      const result = await journalService.close()
      const journalDisabled = journalService.status?.enabled === false
      journalClosed = result?.ok === true &&
        result?.closed === true &&
        (journalDisabled ? result?.disabled === true : result?.durable === true)
      if (!journalClosed) {
        errors.push(...getCleanupErrors({
          result,
          fallbackError: new Error(
            "Journal close did not confirm a durable closure acknowledgement",
          ),
        }))
      }
    } catch (error) {
      journalClosed = false
      errors.push(error)
    }
  } else if (journalService) {
    errors.push(new Error("Journal close capability is unavailable; trading process lock will be retained"))
  }

  return {
    journalClosed,
    errors,
  }
}

async function closeEventBus({ eventBus } = {}) {
  if (!eventBus) {
    return []
  }
  if (typeof eventBus.close !== "function") {
    return [new Error("EventBus close capability is unavailable; process lock must be retained")]
  }

  try {
    const result = await eventBus.close({ timeoutMs: EVENT_BUS_CLOSE_TIMEOUT_MS })
    if (result?.ok === true) {
      return []
    }
    return getCleanupErrors({
      result,
      fallbackError: new Error(result?.timedOut === true
        ? "EventBus close timed out"
        : "EventBus close did not complete successfully"),
    })
  } catch (error) {
    return [error]
  }
}

function getProcessLockRetentionError({
  allowProcessLockRelease,
  journalClosed,
  eventBusClosed,
  tradingHistoryApiClosed,
  databaseClosed,
}) {
  if (!allowProcessLockRelease) {
    return new Error("Harvester trading process lock retained because runtime shutdown was not confirmed")
  }
  if (!journalClosed) {
    return new Error("Harvester trading process lock retained because Journal shutdown was not confirmed")
  }
  if (!eventBusClosed) {
    return new Error("Harvester trading process lock retained because EventBus shutdown was not confirmed")
  }
  if (!tradingHistoryApiClosed) {
    return new Error("Harvester trading process lock retained because trading-history API shutdown was not confirmed")
  }
  if (!databaseClosed) {
    return new Error("Harvester trading process lock retained because persistence shutdown was not confirmed")
  }
  return null
}

async function releaseProcessLock({
  processLock,
  allowProcessLockRelease,
  journalClosed,
  eventBusClosed,
  tradingHistoryApiClosed,
  databaseClosed,
} = {}) {
  if (!processLock) {
    return []
  }
  const retentionError = getProcessLockRetentionError({
    allowProcessLockRelease,
    journalClosed,
    eventBusClosed,
    tradingHistoryApiClosed,
    databaseClosed,
  })
  if (retentionError) {
    return [retentionError]
  }
  try {
    const result = await processLock.release()
    if (isProcessLockReleaseConfirmed(result)) {
      return []
    }
    return getCleanupErrors({
      result,
      fallbackError: new Error("Harvester trading process lock release failed"),
    })
  } catch (error) {
    return [error]
  }
}
function reportObservabilityCleanupErrors({ errors, logger } = {}) {
  if (errors.length === 0) {
    return
  }

  try {
    logger?.error?.({
      message: "observability shutdown incomplete",
      errorCount: errors.length,
      errors,
    })
  } catch {
    try {
      process.stderr.write(`Harvester observability shutdown incomplete (${errors.length} cleanup errors).\n`)
    } catch {
      // Cleanup diagnostics must not interrupt remaining shutdown work.
    }
  }
}

async function closeTradingHistoryApi({ service, logger } = {}) {
  if (!service) {
    return []
  }
  if (typeof service.close !== "function") {
    return [new Error("Trading-history API close capability is unavailable; process lock must be retained")]
  }
  try {
    const result = await service.close()
    if (result === false || result?.ok === false) {
      return getCleanupErrors({
        result,
        fallbackError: new Error("Trading-history API close did not complete successfully"),
      })
    }
    return []
  } catch (error) {
    try {
      logger?.error?.({
        message: "Harvester trading-history API shutdown failed.",
        errorName: error?.name ?? "Error",
        errorCode: error?.code ?? "HARVESTER_TRADING_HISTORY_API_SHUTDOWN_FAILED",
      })
    } catch {
      // Optional API diagnostics must not interrupt remaining process cleanup.
    }
    return [error]
  }
}

async function closeLedgerPersistence({ ledgerPersistence } = {}) {
  if (typeof ledgerPersistence?.close !== "function") {
    return []
  }
  try {
    await ledgerPersistence.close()
    return []
  } catch (error) {
    return [error]
  }
}

async function closeObservability({
  journalService,
  eventBus,
  processLock,
  orderHistoryPersistence,
  ledgerPersistence,
  tradingHistoryApi,
  allowProcessLockRelease = true,
  deferProcessLockRelease = false,
  logger,
} = {}) {
  const journalResult = await closeJournalService({ journalService })
  const eventBusErrors = await closeEventBus({ eventBus })
  const tradingHistoryApiErrors = await closeTradingHistoryApi({
    service: tradingHistoryApi,
    logger,
  })
  const databaseErrors = eventBusErrors.length > 0 || tradingHistoryApiErrors.length > 0
    ? [new Error("Harvester persistence was retained because EventBus or trading-history API shutdown was not confirmed.")]
    : [
        ...(tradingHistoryApi ? [] : await closeLedgerPersistence({ ledgerPersistence })),
        ...await closeHarvesterPersistence({
          observer: orderHistoryPersistence?.observer,
          relationalOrderObserver: orderHistoryPersistence?.relationalOrderObserver,
          fillObserver: orderHistoryPersistence?.fillObserver,
          runtimeErrorObserver: orderHistoryPersistence?.runtimeErrorObserver,
          database: orderHistoryPersistence?.database,
          relationalDatabase: orderHistoryPersistence?.relationalDatabase,
          logger,
        }),
      ]
  const processLockErrors = deferProcessLockRelease
    ? []
    : await releaseProcessLock({
        processLock,
        allowProcessLockRelease,
        journalClosed: journalResult.journalClosed,
        eventBusClosed: eventBusErrors.length === 0,
        tradingHistoryApiClosed: tradingHistoryApiErrors.length === 0,
        databaseClosed: databaseErrors.length === 0,
      })
  const errors = [
    ...journalResult.errors,
    ...eventBusErrors,
    ...tradingHistoryApiErrors,
    ...databaseErrors,
    ...processLockErrors,
  ]

  reportObservabilityCleanupErrors({
    errors,
    logger,
  })
  return errors
}

export {
  classifyJournalFlushFailure,
  closeEventBus,
  closeJournalService,
  closeObservability,
  closeTradingHistoryApi,
  createDefaultJournalService,
  getCleanupErrors,
  getProcessLockRetentionError,
  isProcessLockReleaseConfirmed,
  logSystem,
  logTelegramNotificationSummary,
  releaseProcessLock,
  reportObservabilityCleanupErrors,
}