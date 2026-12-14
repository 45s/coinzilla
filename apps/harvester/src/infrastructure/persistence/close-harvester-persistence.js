import { OrderHistoryPersistenceError } from "./order-history-persistence-error.js"
import { createPersistenceLifecycle } from "./architecture/persistence-lifecycle.js"

function reportCloseFailure({ logger, error, stage } = {}) {
  try {
    logger?.error?.({
      message: "Order history persistence cleanup failed",
      persistenceStage: stage,
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
    })
  } catch {
    // Cleanup diagnostics must not prevent later resources from closing.
  }
}

async function closeObserver({ observer, logger, stage } = {}) {
  if (typeof observer?.close !== "function") {
    return []
  }
  try {
    const result = await observer.close()
    return result?.ok === false && Array.isArray(result.errors)
      ? result.errors
      : []
  } catch (cause) {
    const error = new OrderHistoryPersistenceError({
      stage,
      cause,
    })
    reportCloseFailure({
      logger,
      error,
      stage,
    })
    return [error]
  }
}

async function closeDatabase({ database, logger, stage } = {}) {
  if (typeof database?.close !== "function" || database.state === "closed") {
    return []
  }
  try {
    await database.close()
    return []
  } catch (cause) {
    const error = new OrderHistoryPersistenceError({
      stage,
      cause,
    })
    reportCloseFailure({
      logger,
      error,
      stage,
    })
    return [error]
  }
}

/**
 * Drain every projection observer before closing either SQLite connection.
 *
 * @param {{observer?: object, legacyObserver?: object, relationalOrderObserver?: object, fillObserver?: object, runtimeErrorObserver?: object, database?: object, relationalDatabase?: object, logger?: object}} input
 * @returns {Promise<Error[]>} Cleanup failures for process shutdown diagnostics.
 */
export async function closeHarvesterPersistence({
  observer,
  legacyObserver,
  relationalOrderObserver,
  fillObserver,
  runtimeErrorObserver,
  database,
  relationalDatabase,
  logger,
} = {}) {
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({
    name: "relational-database",
    close: () => closeDatabase({
      database: relationalDatabase,
      logger,
      stage: "relational-database-close",
    }),
  })
  lifecycle.register({
    name: "legacy-database",
    close: () => closeDatabase({
      database,
      logger,
      stage: "legacy-database-close",
    }),
  })
  lifecycle.register({
    name: "runtime-error-observer",
    close: () => closeObserver({
      observer: runtimeErrorObserver,
      logger,
      stage: "runtime-error-observer-close",
    }),
  })
  lifecycle.register({
    name: "fill-observer",
    close: () => closeObserver({
      observer: fillObserver,
      logger,
      stage: "fill-observer-close",
    }),
  })
  lifecycle.register({
    name: "relational-order-observer",
    close: () => closeObserver({
      observer: relationalOrderObserver,
      logger,
      stage: "relational-order-observer-close",
    }),
  })
  lifecycle.register({
    name: "legacy-order-observer",
    close: () => closeObserver({
      observer: legacyObserver ?? observer,
      logger,
      stage: "legacy-observer-close",
    }),
  })
  return lifecycle.closeAll()
}
