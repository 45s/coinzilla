import { randomUUID } from "node:crypto"
import { createDatabase, createMongoProvider } from "@coinzilla/db"
import { defaultLogger, SystemCustomError } from "@coinzilla/utils"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"

const HEALTH_COLLECTION = "ledger_health_probes"
const HEALTH_CLEANUP_TIMEOUT_MS = 4_000
const LEDGER_COLLECTIONS = Object.freeze([
  ["executions", "ledger_executions"],
  ["orders", "ledger_orders"],
  ["syncCursors", "ledger_history_sync_cursors"],
  ["syncStatuses", "ledger_sync_status"],
])

function resolveHealthProbeErrorCode({ operation, code } = {}) {
  if (code) {
    return code
  }
  if (operation === "delete") {
    return "LEDGER_MONGODB_HEALTH_PROBE_CLEANUP_FAILED"
  }
  return "LEDGER_MONGODB_HEALTH_PROBE_FAILED"
}

class LedgerMongoHealthProbeError extends SystemCustomError {
  constructor({ operation, cause, code } = {}) {
    super(`Ledger MongoDB health probe ${operation} operation failed.`, {
      code: resolveHealthProbeErrorCode({
        operation,
        code,
      }),
      context: {
        operation,
        collection: HEALTH_COLLECTION,
      },
      cause,
    })
    this.operation = operation
  }
}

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
  const pending = [error]
  const chain = []
  while (pending.length > 0 && chain.length < 10) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    chain.push(Object.freeze({
      name: typeof current.name === "string" ? current.name : "Error",
      code: typeof current.code === "string" ? current.code : null,
      message: redactDiagnosticText(current.message ?? current),
    }))
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return Object.freeze(chain)
}

function logHealthFailure({ logger, error, operation, databaseName, latencyMs } = {}) {
  try {
    logger?.error?.({
      message: "Ledger MongoDB CRUD health probe failed",
      component: "ledger-mongodb-health",
      operation: error?.operation ?? operation,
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

function createHealthProbeRecord({ id } = {}) {
  return {
    id,
    kind: "ledger-mongodb-health-probe",
    status: "created",
    createdAt: new Date().toISOString(),
  }
}

async function createHealthProbeRecordInDatabase({ database, record } = {}) {
  return database.create({
    collection: HEALTH_COLLECTION,
    record,
  })
}

async function verifyCreatedHealthProbeRecord({ database, id } = {}) {
  const stored = await database.readOne({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (stored?.id !== id || stored.status !== "created") {
    throw new TypeError("MongoDB health probe could not read its created record")
  }
}

async function updateHealthProbeRecord({ database, id } = {}) {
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
}

async function verifyUpdatedHealthProbeRecord({ database, id } = {}) {
  const stored = await database.readOne({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (stored?.id !== id || stored.status !== "updated") {
    throw new TypeError("MongoDB health probe could not verify its updated record")
  }
}

function createHealthOperationTimeoutError(operation) {
  const error = new Error(`Ledger MongoDB health probe ${operation} operation timed out`)
  error.operation = operation
  return error
}

async function runBoundedOperation({ operation, action, deadline, timeoutMs } = {}) {
  const remainingMs = timeoutMs ?? Math.max(0, deadline - Date.now())
  if (remainingMs <= 0) {
    throw createHealthOperationTimeoutError(operation)
  }
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise((...callbacks) => {
        const [, reject] = callbacks
        timeout = setTimeout(
          () => reject(createHealthOperationTimeoutError(operation)),
          remainingMs,
        )
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

async function deleteHealthProbeRecord({ database, id, created } = {}) {
  const deleted = await database.delete({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (created && deleted !== true) {
    throw new Error("MongoDB health probe record was not removed during cleanup")
  }
}

function createCleanupFailure({ probeError, cleanupError } = {}) {
  if (!probeError) {
    return cleanupError
  }
  if (!cleanupError) {
    return probeError
  }
  return new LedgerMongoHealthProbeError({
    operation: "delete",
    cause: new AggregateError(
      [probeError, cleanupError],
      "MongoDB health probe and disposable record cleanup both failed",
      { cause: probeError },
    ),
  })
}

async function executeRemainingCrudProbeSteps({ database, id, deadline, onOperation } = {}) {
  const steps = [
    {
      operation: "read",
      action: () => verifyCreatedHealthProbeRecord({
        database,
        id,
      }),
    },
    {
      operation: "update",
      action: () => updateHealthProbeRecord({
        database,
        id,
      }),
    },
    {
      operation: "read-after-update",
      action: () => verifyUpdatedHealthProbeRecord({
        database,
        id,
      }),
    },
  ]
  for (const step of steps) {
    onOperation(step.operation)
    await runBoundedOperation({
      ...step,
      deadline,
    })
  }
}

async function cleanupHealthProbeRecord({ database, id, created } = {}) {
  await runBoundedOperation({
    operation: "delete",
    timeoutMs: HEALTH_CLEANUP_TIMEOUT_MS,
    action: () => deleteHealthProbeRecord({
      database,
      id,
      created,
    }),
  })
}

async function runCrudProbe({ database, deadline, onOperation } = {}) {
  const id = `ledger-health-${randomUUID()}`
  let created = false
  let probeError
  let cleanupError
  let operation = "create"
  const reportOperation = (nextOperation) => {
    operation = nextOperation
    onOperation(operation)
  }
  try {
    reportOperation("create")
    const createdRecord = await runBoundedOperation({
      operation: "create",
      deadline,
      action: () => createHealthProbeRecordInDatabase({
        database,
        record: createHealthProbeRecord({ id }),
      }),
    })
    created = true
    if (createdRecord?.id !== id || createdRecord.status !== "created") {
      throw new TypeError("MongoDB health probe create returned an invalid record")
    }
    await executeRemainingCrudProbeSteps({
      database,
      id,
      deadline,
      onOperation: reportOperation,
    })
  } catch (cause) {
    probeError = new LedgerMongoHealthProbeError({
      operation: cause?.operation ?? operation,
      cause,
    })
  } finally {
    try {
      reportOperation("delete")
      await cleanupHealthProbeRecord({
        database,
        id,
        created,
      })
    } catch (cause) {
      cleanupError = new LedgerMongoHealthProbeError({
        operation: "delete",
        cause,
      })
    }
  }
  const error = createCleanupFailure({
    probeError,
    cleanupError,
  })
  if (error) {
    throw error
  }
}

async function readLedgerCollectionPresence({ database, deadline, onOperation } = {}) {
  const collections = []
  for (const [name, collection] of LEDGER_COLLECTIONS) {
    const operation = `read-${name}`
    onOperation(operation)
    const records = await runBoundedOperation({
      operation,
      deadline,
      action: () => database.readMany({
        collection,
        query: { limit: 1 },
      }),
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
    const deadline = startedAt + timeoutMs
    let operation = "create"
    try {
      await runCrudProbe({
        database,
        deadline,
        onOperation: (nextOperation) => {
          operation = nextOperation
        },
      })
      const collections = await readLedgerCollectionPresence({
        database,
        deadline,
        onOperation: (nextOperation) => {
          operation = nextOperation
        },
      })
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
