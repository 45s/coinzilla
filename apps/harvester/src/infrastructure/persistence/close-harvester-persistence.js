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
function registerPersistenceResourceClosers({
  lifecycle,
  observer,
  legacyObserver,
  relationalOrderObserver,
  fillObserver,
  runtimeErrorObserver,
  database,
  relationalDatabase,
  logger,
}) {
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
  const observers = [
    ["runtime-error-observer", runtimeErrorObserver, "runtime-error-observer-close"],
    ["fill-observer", fillObserver, "fill-observer-close"],
    ["relational-order-observer", relationalOrderObserver, "relational-order-observer-close"],
    ["legacy-order-observer", legacyObserver ?? observer, "legacy-observer-close"],
  ]
  for (const [name, resource, stage] of observers) {
    lifecycle.register({
      name,
      close: () => closeObserver({ observer: resource, logger, stage }),
    })
  }
}

/**
 * Drain every projection observer before closing either SQLite connection.
 *
 * @param {{observer?: object, legacyObserver?: object, relationalOrderObserver?: object, fillObserver?: object, runtimeErrorObserver?: object, database?: object, relationalDatabase?: object, logger?: object}} input
 * @returns {Promise<Error[]>} Cleanup failures for process shutdown diagnostics.
 */
export async function closeHarvesterPersistence(input = {}) {
  const lifecycle = createPersistenceLifecycle()
  registerPersistenceResourceClosers({
    ...input,
    lifecycle,
  })
  return lifecycle.closeAll()
}
