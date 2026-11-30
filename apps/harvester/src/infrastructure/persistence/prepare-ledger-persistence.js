import { randomUUID } from "node:crypto"
import { createDatabase, createMongoProvider } from "@coinzilla/db"
import { defaultLogger } from "@coinzilla/utils"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"

const HEALTH_COLLECTION = "ledger_health_probes"
const LEDGER_COLLECTIONS = Object.freeze([
  ["executions", "ledger_executions"],
  ["orders", "ledger_orders"],
  ["syncCursors", "ledger_history_sync_cursors"],
  ["syncStatuses", "ledger_sync_status"],
])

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

function redactDiagnosticText(value) {
  return String(value ?? "Unknown MongoDB error")
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[REDACTED_MONGODB_URI]")
    .replace(/((?:password|passwd|pwd|token|secret)=)[^&\s]+/gi, "$1[REDACTED]")
}

function describeErrorChain(error) {
  const chain = []
  let current = error
  while (current && chain.length < 5) {
    chain.push(Object.freeze({
      name: typeof current.name === "string" ? current.name : "Error",
      code: typeof current.code === "string" ? current.code : null,
      message: redactDiagnosticText(current.message ?? current),
    }))
    current = current.cause
  }
  return Object.freeze(chain)
}

function logHealthFailure({ logger, error, operation, databaseName, latencyMs } = {}) {
  try {
    logger?.error?.({
      message: "Ledger MongoDB CRUD health probe failed",
      component: "ledger-mongodb-health",
      operation,
      databaseName,
      latencyMs,
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? "LEDGER_MONGODB_HEALTH_CHECK_FAILED",
      causeChain: describeErrorChain(error),
    })
  } catch {
    // Diagnostics must never interrupt Ledger reads or Harvester lifecycle.
  }
}

function logHealthSuccess({ logger, databaseName, latencyMs, collections } = {}) {
  try {
    logger?.info?.({
      message: "Ledger MongoDB CRUD health probe succeeded",
      component: "ledger-mongodb-health",
      operation: "create-read-update-read-delete",
      databaseName,
      latencyMs,
      collections,
      probeCollection: HEALTH_COLLECTION,
    })
  } catch {
    // Diagnostics must never interrupt Ledger reads or Harvester lifecycle.
  }
}

async function runCrudProbe({ database } = {}) {
  const id = `ledger-health-${randomUUID()}`
  const createdAt = new Date().toISOString()
  let operation = "create"
  let created = false
  let probeError
  let cleanupError
  try {
    const record = await database.create({
      collection: HEALTH_COLLECTION,
      record: {
        id,
        kind: "ledger-mongodb-health-probe",
        status: "created",
        createdAt,
      },
    })
    created = true
    if (record?.id !== id || record.status !== "created") {
      throw new TypeError("MongoDB health probe create returned an invalid record")
    }

    operation = "read"
    const stored = await database.readOne({
      collection: HEALTH_COLLECTION,
      id,
    })
    if (stored?.id !== id || stored.status !== "created") {
      throw new TypeError("MongoDB health probe could not read its created record")
    }

    operation = "update"
    const updated = await database.update({
      collection: HEALTH_COLLECTION,
      id,
      changes: {
        status: "updated",
        updatedAt: new Date().toISOString(),
      },
    })
    if (updated?.id !== id || updated.status !== "updated") {
      throw new TypeError("MongoDB health probe update returned an invalid record")
    }

    operation = "read-after-update"
    const reread = await database.readOne({
      collection: HEALTH_COLLECTION,
      id,
    })
    if (reread?.id !== id || reread.status !== "updated") {
      throw new TypeError("MongoDB health probe could not verify its updated record")
    }
  } catch (error) {
    probeError = error
  } finally {
    operation = "delete"
    try {
      const deleted = await database.delete({
        collection: HEALTH_COLLECTION,
        id,
      })
      if (created && deleted !== true) {
        throw new Error("MongoDB health probe record was not removed during cleanup")
      }
    } catch (error) {
      cleanupError = error
    }
  }

  if (probeError && cleanupError) {
    throw new AggregateError(
      [probeError, cleanupError],
      "MongoDB health probe failed and its disposable record cleanup also failed",
    )
  }
  if (probeError) {
    throw probeError
  }
  if (cleanupError) {
    throw cleanupError
  }
}

async function readLedgerCollectionPresence({ database } = {}) {
  const collections = []
  for (const [name, collection] of LEDGER_COLLECTIONS) {
    const records = await database.readMany({
      collection,
      query: { limit: 1 },
    })
    if (!Array.isArray(records)) {
      throw new TypeError("Ledger MongoDB health probe returned an invalid collection result")
    }
    collections.push([name, records.length > 0])
  }
  return Object.freeze(Object.fromEntries(collections))
}

function createStorageStatusReader({ database, databaseName, timeoutMs, logger } = {}) {
  return async function getStorageStatus() {
    const checkedAt = new Date().toISOString()
    const startedAt = Date.now()
    let operation = "crud-probe"
    try {
      const probe = (async () => {
        await runCrudProbe({ database })
        operation = "ledger-collection-reads"
        return readLedgerCollectionPresence({ database })
      })()
      let timeout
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
      const latencyMs = Date.now() - startedAt
      logHealthSuccess({
        logger,
        databaseName,
        latencyMs,
        collections,
      })
      return Object.freeze({
        state: "connected",
        configured: true,
        databaseName,
        checkedAt,
        latencyMs,
        collections,
        errorCode: null,
      })
    } catch (error) {
      const latencyMs = Date.now() - startedAt
      logHealthFailure({
        logger,
        error,
        operation,
        databaseName,
        latencyMs,
      })
      return Object.freeze({
        state: "unavailable",
        configured: true,
        databaseName,
        checkedAt,
        latencyMs,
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
  logger = defaultLogger,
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
      logger,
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
