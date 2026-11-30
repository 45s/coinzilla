import { createDatabase, createMongoProvider } from "@coinzilla/db"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"

function unavailable({ code, state, databaseName = null, cause } = {}) {
  return Object.freeze({
    available: false,
    code,
    ...(cause === undefined ? {} : { cause }),
    getStorageStatus: async () => Object.freeze({
      state,
      configured: state !== "not_configured",
      databaseName,
      checkedAt: new Date().toISOString(),
      latencyMs: null,
      collections: null,
      errorCode: code,
    }),
    close: async () => {},
  })
}

function createStorageStatusReader({ database, databaseName, timeoutMs } = {}) {
  return async function getStorageStatus() {
    const checkedAt = new Date().toISOString()
    const startedAt = Date.now()
    try {
      let timeout
      const probe = Promise.all([
        ["executions", "ledger_executions"],
        ["orders", "ledger_orders"],
        ["syncCursors", "ledger_history_sync_cursors"],
        ["syncStatuses", "ledger_sync_status"],
      ].map(async (entry) => {
        const [name, collection] = entry
        const records = await database.readMany({
          collection,
          query: { limit: 1 },
        })
        if (!Array.isArray(records)) {
          throw new TypeError("Ledger MongoDB health probe returned an invalid collection result")
        }
        return [name, records.length > 0]
      }))
      let collections
      try {
        const timeoutPromise = new Promise((...callbacks) => {
          const [, reject] = callbacks
          timeout = setTimeout(() => reject(new Error("Ledger MongoDB health probe timed out")), timeoutMs)
        })
        collections = await Promise.race([probe, timeoutPromise])
      } finally {
        clearTimeout(timeout)
      }
      return Object.freeze({
        state: "connected",
        configured: true,
        databaseName,
        checkedAt,
        latencyMs: Date.now() - startedAt,
        collections: Object.freeze(Object.fromEntries(collections)),
        errorCode: null,
      })
    } catch {
      return Object.freeze({
        state: "unavailable",
        configured: true,
        databaseName,
        checkedAt,
        latencyMs: Date.now() - startedAt,
        collections: null,
        errorCode: "LEDGER_MONGODB_HEALTH_CHECK_FAILED",
      })
    }
  }
}

/**
 * Prepare the optional MongoDB-backed Ledger persistence resources.
 *
 * MongoDB is deliberately optional to Harvester trading startup. If it is
 * unavailable, Ledger endpoints can report the exact unavailable state while
 * existing trading runtime and persistence continue independently.
 */
export async function prepareLedgerPersistence({
  env = process.env,
  createDatabase: createDatabaseFactory = createDatabase,
  createMongoProvider: createMongoProviderFactory = createMongoProvider,
  healthCheckTimeoutMs = 4_000,
} = {}) {
  const uri = env.HARVESTER_LEDGER_MONGODB_URI
  if (typeof uri !== "string" || uri.trim() === "") {
    return unavailable({
      code: "LEDGER_MONGODB_NOT_CONFIGURED",
      state: "not_configured",
    })
  }
  const databaseName = env.HARVESTER_LEDGER_MONGODB_DATABASE ?? "coinzilla_ledger"
  let database
  try {
    const provider = createMongoProviderFactory({
      uri,
      databaseName,
    })
    database = createDatabaseFactory({ provider })
    await database.connect()
    const executionRepository = createLedgerExecutionRepository({
      database,
    })
    const repositories = createLedgerHistoryRepositories({
      database,
    })
    const getStorageStatus = createStorageStatusReader({
      database,
      databaseName,
      timeoutMs: healthCheckTimeoutMs,
    })
    return Object.freeze({
      available: true,
      executionRepository,
      orderRepository: repositories.orderRepository,
      cursorRepository: repositories.cursorRepository,
      getStorageStatus,
      close: async () => database.close(),
    })
  } catch (error) {
    try {
      await database?.close()
    } catch {
      // Preserve the original MongoDB preparation failure.
    }
    return unavailable({
      code: "LEDGER_MONGODB_UNAVAILABLE",
      state: "unavailable",
      databaseName,
      cause: error,
    })
  }
}
