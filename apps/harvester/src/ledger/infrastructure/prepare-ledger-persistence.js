import { randomUUID } from "node:crypto"
import { basename } from "node:path"
import { createDatabase, createMongoProvider, createSqliteProvider } from "@coinzilla/db"
import { defaultLogger, SystemCustomError } from "@coinzilla/utils"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { assertLedgerExecutionRepository } from "../application/ports/ledger-execution-repository.js"
import { assertLedgerOrderHistoryRepository } from "../application/ports/ledger-order-history-repository.js"
import { assertLedgerHistoryCursorRepository } from "../application/ports/ledger-history-cursor-repository.js"
import { resolveLedgerSqliteFilename } from "./resolve-ledger-sqlite-filename.js"
import { resolveHarvesterPersistenceConfig } from "../../persistence/infrastructure/architecture/persistence-config.js"
import { createHarvesterPersistenceProvider } from "../../persistence/infrastructure/architecture/persistence-registry.js"
import { createPersistenceLifecycle } from "../../persistence/infrastructure/architecture/persistence-lifecycle.js"
import { createPersistenceHealthStatus } from "../../persistence/infrastructure/architecture/persistence-health.js"

const HEALTH_COLLECTION = "ledger_health_probes"
const HEALTH_CLEANUP_TIMEOUT_MS = 4_000
const LEDGER_COLLECTIONS = Object.freeze([
  ["executions", "ledger_executions"],
  ["orders", "ledger_orders"],
  ["positions", "ledger_positions"],
  ["positionRebuilds", "ledger_position_rebuilds"],
  ["syncCursors", "ledger_history_sync_cursors"],
  ["syncStatuses", "ledger_sync_status"],
])

function resolveHealthProbeErrorCode({ operation, code, providerName = "mongodb" } = {}) {
  if (code) {
    return code
  }
  if (operation === "delete") {
    return `LEDGER_${providerName.toUpperCase()}_HEALTH_PROBE_CLEANUP_FAILED`
  }
  return `LEDGER_${providerName.toUpperCase()}_HEALTH_PROBE_FAILED`
}

class LedgerStorageHealthProbeError extends SystemCustomError {
  constructor({ operation, cause, code, providerName = "mongodb" } = {}) {
    super(`Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} health probe ${operation} operation failed.`, {
      code: resolveHealthProbeErrorCode({
        operation,
        code,
        providerName,
      }),
      context: {
        operation,
        collection: HEALTH_COLLECTION,
        providerName,
      },
      cause,
    })
    this.operation = operation
  }
}

function unavailable({
  code,
  state,
  databaseName = null,
  cause,
  operation,
  providerName = null,
  persistenceComposition,
  required = false,
} = {}) {
  const health = persistenceComposition?.reportHealth("ledger", {
    state,
    code,
    databaseName,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName ?? "mongodb",
    state,
    required,
    code,
    databaseName,
  })
  const diagnostic = cause === undefined
    ? null
    : Object.freeze({
      errorName: typeof cause?.name === "string" ? cause.name : "Error",
      errorCode: normalizeDiagnosticCode(cause?.code) ?? code,
      causeChain: describeErrorChain(cause),
    })
  return Object.freeze({
    available: false,
    code,
    provider: providerName,
    state,
    health,
    ...(cause === undefined ? {} : { cause }),
    getStorageStatus: async () => Object.freeze({
      ...health,
      configured: !["not_configured", "disabled"].includes(state),
      databaseName,
      checkedAt: new Date().toISOString(),
      latencyMs: null,
      collections: null,
      errorCode: code,
      failedOperation: cause === undefined ? null : operation ?? "initialize",
      diagnostic,
    }),
    close: async () => {},
  })
}

function normalizeDiagnosticCode(value) {
  if (typeof value === "string" && value.trim()) {
    return value
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value)
  }
  return null
}

function redactDiagnosticText(value) {
  return String(value ?? "Unknown Ledger provider error")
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
      code: normalizeDiagnosticCode(current.code),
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

function describeProcessError(error) {
  const [description] = describeErrorChain(error)
  return description ?? {
    name: "Error",
    code: null,
    message: "Unknown Ledger provider error",
  }
}

function logHealthFailure({ logger, error, operation, databaseName, latencyMs, providerName = "mongodb" } = {}) {
  try {
    logger?.error?.({
      message: `Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} CRUD health probe failed`,
      component: `ledger-${providerName}-health`,
      operation: error?.operation ?? operation,
      databaseName,
      latencyMs,
      errorName: typeof error?.name === "string" ? error.name : "Error",
      errorCode: error?.code ?? `LEDGER_${providerName.toUpperCase()}_HEALTH_CHECK_FAILED`,
      causeChain: describeErrorChain(error),
    })
  } catch {
    // Diagnostics must never interrupt Ledger reads or Harvester lifecycle.
  }
}

function logHealthSuccess({ logger, databaseName, latencyMs, collections, providerName = "mongodb" } = {}) {
  try {
    logger?.info?.({
      message: `Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} CRUD health probe succeeded`,
      component: `ledger-${providerName}-health`,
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

function createHealthProbeRecord({ id, providerName = "mongodb" } = {}) {
  return {
    id,
    kind: `ledger-${providerName}-health-probe`,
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
    throw new TypeError("Ledger storage health probe could not read its created record")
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
    throw new TypeError("Ledger storage health probe update returned an invalid record")
  }
}

async function verifyUpdatedHealthProbeRecord({ database, id } = {}) {
  const stored = await database.readOne({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (stored?.id !== id || stored.status !== "updated") {
    throw new TypeError("Ledger storage health probe could not verify its updated record")
  }
}

function createHealthOperationTimeoutError(operation) {
  const error = new Error(`Ledger storage health probe ${operation} operation timed out`)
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
    throw new Error("Ledger storage health probe record was not removed during cleanup")
  }
}

function createCleanupFailure({ probeError, cleanupError, providerName = "mongodb" } = {}) {
  if (!probeError) {
    return cleanupError
  }
  if (!cleanupError) {
    return probeError
  }
  return new LedgerStorageHealthProbeError({
    operation: "delete",
    providerName,
    cause: new AggregateError(
      [probeError, cleanupError],
      "Ledger storage health probe and disposable record cleanup both failed",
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

function createHealthProbeFailure({ operation, cause, providerName }) {
  return new LedgerStorageHealthProbeError({
    operation,
    cause,
    providerName,
  })
}

function throwHealthProbeFailures({ probeError, cleanupError, providerName }) {
  const error = createCleanupFailure({
    probeError,
    cleanupError,
    providerName,
  })
  if (error) {
    throw error
  }
}

async function runCrudProbe({ database, deadline, onOperation, providerName = "mongodb" } = {}) {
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
        record: createHealthProbeRecord({
          id,
          providerName,
        }),
      }),
    })
    created = true
    if (createdRecord?.id !== id || createdRecord.status !== "created") {
      throw new TypeError("Ledger storage health probe create returned an invalid record")
    }
    await executeRemainingCrudProbeSteps({
      database,
      id,
      deadline,
      onOperation: reportOperation,
    })
  } catch (cause) {
    probeError = createHealthProbeFailure({
      operation: cause?.operation ?? operation,
      cause,
      providerName,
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
      cleanupError = createHealthProbeFailure({
        operation: "delete",
        cause,
        providerName,
      })
    }
  }
  throwHealthProbeFailures({ probeError,
cleanupError,
providerName })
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
      throw new TypeError("Ledger storage health probe returned an invalid collection result")
    }
    collections.push([name, records.length > 0])
  }
  return Object.freeze(Object.fromEntries(collections))
}

function createConnectedStorageStatus({
  persistenceComposition,
  providerName,
  required,
  databaseName,
  checkedAt,
  latencyMs,
  collections,
}) {
  const health = persistenceComposition?.reportHealth("ledger", {
    state: "connected",
    checkedAt,
    latencyMs,
    databaseName,
    collections,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName,
    required,
    state: "connected",
    checkedAt,
    latencyMs,
    databaseName,
    collections,
  })
  return Object.freeze({
    ...health,
    configured: true,
    databaseName,
    checkedAt,
    latencyMs,
    collections,
    errorCode: null,
  })
}

function createUnavailableStorageStatus({
  persistenceComposition,
  providerName,
  required,
  databaseName,
  checkedAt,
  latencyMs,
  operation,
  error,
}) {
  const errorCode = `LEDGER_${providerName.toUpperCase()}_HEALTH_CHECK_FAILED`
  const health = persistenceComposition?.reportHealth("ledger", {
    state: "unavailable",
    code: errorCode,
    checkedAt,
    latencyMs,
    databaseName,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName,
    required,
    state: "unavailable",
    code: errorCode,
    checkedAt,
    latencyMs,
    databaseName,
  })
  return Object.freeze({
    ...health,
    configured: true,
    databaseName,
    checkedAt,
    latencyMs,
    collections: null,
    errorCode,
    failedOperation: operation,
    diagnostic: Object.freeze({
      errorName: error?.name ?? "Error",
      errorCode: normalizeDiagnosticCode(error?.code) ?? errorCode,
      causeChain: describeErrorChain(error),
    }),
  })
}

async function runStorageHealthProbe({ database, deadline, providerName, onOperation }) {
  await runCrudProbe({
    database,
    deadline,
    providerName,
    onOperation,
  })
  return readLedgerCollectionPresence({
    database,
    deadline,
    onOperation,
  })
}

function createStorageStatusReader({
  database,
  databaseName,
  timeoutMs,
  logger,
  providerName = "mongodb",
  persistenceComposition,
  required = false,
} = {}) {
  return async function getStorageStatus() {
    const checkedAt = new Date().toISOString()
    const startedAt = Date.now()
    const deadline = startedAt + timeoutMs
    let operation = "create"
    const onOperation = (nextOperation) => {
      operation = nextOperation
    }
    try {
      const collections = await runStorageHealthProbe({
        database,
        deadline,
        providerName,
        onOperation,
      })
      const latencyMs = Date.now() - startedAt
      logHealthSuccess({ logger,
databaseName,
latencyMs,
collections,
providerName })
      return createConnectedStorageStatus({
        persistenceComposition,
        providerName,
        required,
        databaseName,
        checkedAt,
        latencyMs,
        collections,
      })
    } catch (error) {
      const latencyMs = Date.now() - startedAt
      logHealthFailure({ logger,
error,
operation,
databaseName,
latencyMs,
providerName })
      return createUnavailableStorageStatus({
        persistenceComposition,
        providerName,
        required,
        databaseName,
        checkedAt,
        latencyMs,
        operation: error?.operation ?? operation,
        error,
      })
    }
  }
}

function createLedgerProviderFactory({ persistenceComposition, profile }) {
  return persistenceComposition?.createProvider
    ?? ((input) => createHarvesterPersistenceProvider({
      ...input,
      profile,
    }))
}

function createMongoLedgerProvider({ providerFactory, createMongoProviderFactory, providerName, env, persistenceComposition, profile }) {
  const uri = env.HARVESTER_LEDGER_MONGODB_URI
  if (typeof uri !== "string" || uri.trim() === "") {
    return {
      unavailable: unavailable({
        code: "LEDGER_MONGODB_NOT_CONFIGURED",
        state: "not_configured",
        providerName,
        persistenceComposition,
        required: profile.required,
      }),
    }
  }
  const databaseName = env.HARVESTER_LEDGER_MONGODB_DATABASE ?? "coinzilla_ledger"
  return {
    provider: providerFactory({
      profileName: "ledger",
      factories: {
        mongodb: () => createMongoProviderFactory({ uri,
databaseName }),
      },
    }),
    databaseName,
  }
}

async function createSqliteLedgerProvider({ providerFactory, env, tradingMode, createSqliteProviderFactory }) {
  if (tradingMode !== "testnet" && tradingMode !== "live") {
    throw Object.assign(
      new TypeError("TRADING_MODE must be explicitly testnet or live for Ledger SQLite persistence"),
      { code: "LEDGER_SQLITE_TRADING_MODE_INVALID" },
    )
  }
  const filename = await resolveLedgerSqliteFilename({ tradingMode,
env })
  return {
    provider: providerFactory({
      profileName: "ledger",
      factories: {
        sqlite: () => createSqliteProviderFactory({ filename,
timeout: 5_000 }),
      },
    }),
    databaseName: basename(filename),
  }
}

async function resolveLedgerProvider({
  profile,
  providerName,
  env,
  tradingMode,
  persistenceComposition,
  createMongoProviderFactory,
  createSqliteProviderFactory,
}) {
  const providerFactory = createLedgerProviderFactory({
    persistenceComposition,
    profile,
  })
  if (providerName === "mongodb") {
    return createMongoLedgerProvider({
      providerFactory,
      createMongoProviderFactory,
      providerName,
      env,
      persistenceComposition,
      profile,
    })
  }
  if (providerName === "sqlite") {
    return createSqliteLedgerProvider({
      providerFactory,
      env,
      tradingMode,
      createSqliteProviderFactory,
    })
  }
  throw Object.assign(
    new TypeError(`Unsupported Ledger persistence provider: ${providerName}`),
    { code: "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED" },
  )
}

function createLedgerPersistenceResources({
  database,
  databaseName,
  providerName,
  healthCheckTimeoutMs,
  logger,
  persistenceComposition,
  required,
  lifecycle,
}) {
  const executionRepository = assertLedgerExecutionRepository({
    repository: createLedgerExecutionRepository({ database }),
  })
  const repositories = createLedgerHistoryRepositories({ database })
  const orderRepository = assertLedgerOrderHistoryRepository({
    repository: repositories.orderRepository,
  })
  const cursorRepository = assertLedgerHistoryCursorRepository({
    repository: repositories.cursorRepository,
  })
  const getStorageStatus = createStorageStatusReader({
    database,
    databaseName,
    timeoutMs: healthCheckTimeoutMs,
    logger,
    providerName,
    persistenceComposition,
    required,
  })
  const health = persistenceComposition?.reportHealth("ledger", {
    state: "initializing",
    databaseName,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName,
    required,
    state: "initializing",
    databaseName,
  })
  return Object.freeze({
    available: true,
    provider: providerName,
    state: health.state,
    health,
    database,
    executionRepository,
    orderRepository,
    cursorRepository,
    positionRepository: repositories.positionRepository,
    getStorageStatus,
    close: async () => {
      const errors = await lifecycle.closeAll()
      if (errors.length > 0) {
        throw new AggregateError(errors, "Ledger persistence cleanup failed")
      }
    },
  })
}

function resolveInitializationOperation(error) {
  return error?.operation ?? "initialize"
}

function resolveLedgerPreparationFailure({ error, providerName } = {}) {
  const hasStableCode = typeof error?.code === "string"
    && (error.code.startsWith("LEDGER_") || error.code.startsWith("HARVESTER_PERSISTENCE_"))
  const code = hasStableCode
    ? error.code
    : `LEDGER_${providerName.toUpperCase()}_UNAVAILABLE`
  const isMisconfigured = error?.code === "LEDGER_SQLITE_TRADING_MODE_INVALID"
    || error?.code?.startsWith("HARVESTER_PERSISTENCE_")
  return {
    code,
    state: isMisconfigured ? "misconfigured" : "initialization_failed",
  }
}

async function createLedgerPreparationFailure({
  error,
  lifecycle,
  logger,
  providerName,
  databaseName,
  profile,
  persistenceComposition,
}) {
  const cleanupErrors = await lifecycle.closeAll()
  for (const cleanupError of cleanupErrors) {
    logger?.error?.({
      message: "Ledger persistence cleanup failed after provider preparation error.",
      component: "ledger-persistence",
      stage: "PREPARATION_CLEANUP",
      error: describeProcessError(cleanupError),
    })
  }
  const failure = resolveLedgerPreparationFailure({
    error,
    providerName,
  })
  return unavailable({
    code: failure.code,
    state: failure.state,
    databaseName: databaseName ?? null,
    cause: error,
    operation: resolveInitializationOperation(error),
    providerName,
    persistenceComposition,
    required: profile.required,
  })
}

/**
 * Prepare the optional provider-backed Ledger persistence resources.
 *
 * The selected adapter is optional to Harvester trading startup. If it is
 * unavailable, Ledger endpoints report the exact unavailable state while
 * existing trading runtime and persistence continue independently.
 */
async function createAndConnectLedgerDatabase({ provider, createDatabaseFactory, lifecycle }) {
  const database = createDatabaseFactory({ provider })
  lifecycle.register({
    name: "ledger-database",
    close: async () => {
      if (database.state !== "closed") {
        await database.close()
      }
    },
  })
  await database.connect()
  return database
}

function createDisabledLedgerPersistence({ profile, providerName, persistenceComposition }) {
  return unavailable({
    code: "LEDGER_PERSISTENCE_DISABLED",
    state: "disabled",
    providerName,
    persistenceComposition,
    required: profile.required,
  })
}

async function connectLedgerPersistence({
  profile,
  providerName,
  env,
  tradingMode,
  persistenceComposition,
  createDatabaseFactory,
  createMongoProviderFactory,
  createSqliteProviderFactory,
  healthCheckTimeoutMs,
  logger,
  lifecycle,
  preparation,
}) {
  const resolvedProvider = await resolveLedgerProvider({
    profile,
    providerName,
    env,
    tradingMode,
    persistenceComposition,
    createMongoProviderFactory,
    createSqliteProviderFactory,
  })
  if (resolvedProvider.unavailable) {
    return resolvedProvider.unavailable
  }
  preparation.databaseName = resolvedProvider.databaseName
  const database = await createAndConnectLedgerDatabase({
    provider: resolvedProvider.provider,
    createDatabaseFactory,
    lifecycle,
  })
  return createLedgerPersistenceResources({
    database,
    databaseName: preparation.databaseName,
    providerName,
    healthCheckTimeoutMs,
    logger,
    persistenceComposition,
    required: profile.required,
    lifecycle,
  })
}

async function prepareConfiguredLedgerPersistence({
  profile,
  env,
  tradingMode,
  persistenceComposition,
  createDatabaseFactory,
  createMongoProviderFactory,
  createSqliteProviderFactory,
  healthCheckTimeoutMs,
  logger,
}) {
  const providerName = profile.provider
  const lifecycle = createPersistenceLifecycle()
  const preparation = { databaseName: null }
  try {
    if (providerName !== "mongodb") {
      throw Object.assign(
        new TypeError(`Unsupported Ledger persistence provider: ${providerName}. Ledger requires MongoDB.`),
        { code: "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED" },
      )
    }
    if (!profile.enabled) {
      return createDisabledLedgerPersistence({ profile,
providerName,
persistenceComposition })
    }
    return await connectLedgerPersistence({
      profile,
      providerName,
      env,
      tradingMode,
      persistenceComposition,
      createDatabaseFactory,
      createMongoProviderFactory,
      createSqliteProviderFactory,
      healthCheckTimeoutMs,
      logger,
      lifecycle,
      preparation,
    })
  } catch (error) {
    return createLedgerPreparationFailure({
      error,
      lifecycle,
      logger,
      providerName,
      databaseName: preparation.databaseName,
      profile,
      persistenceComposition,
    })
  }
}

/**
 * Prepare the optional provider-backed Ledger persistence resources.
 *
 * The selected adapter is optional to Harvester trading startup. If it is
 * unavailable, Ledger endpoints report the exact unavailable state while
 * existing trading runtime and persistence continue independently.
 */
export async function prepareLedgerPersistence(input = {}) {
  const {
    env = process.env,
    tradingMode = env.TRADING_MODE,
    persistenceConfig,
    persistenceComposition,
    createDatabase: createDatabaseFactory = createDatabase,
    createMongoProvider: createMongoProviderFactory = createMongoProvider,
    createSqliteProvider: createSqliteProviderFactory = createSqliteProvider,
    healthCheckTimeoutMs = 4_000,
    logger = defaultLogger,
  } = input
  const profile = persistenceComposition?.profiles.ledger
    ?? persistenceConfig?.ledger
    ?? resolveHarvesterPersistenceConfig({ env }).ledger
  return prepareConfiguredLedgerPersistence({
    profile,
    env,
    tradingMode,
    persistenceComposition,
    createDatabaseFactory,
    createMongoProviderFactory,
    createSqliteProviderFactory,
    healthCheckTimeoutMs,
    logger,
  })
}


export function createLedgerStorageStatusReader(input = {}) {
  return createStorageStatusReader(input)
}
