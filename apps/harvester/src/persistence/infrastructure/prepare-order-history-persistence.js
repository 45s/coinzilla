import { createHash } from "node:crypto"
import { access } from "node:fs/promises"
import { basename } from "node:path"
import {
  createDatabase,
  createSqliteDatabase,
  createSqliteProvider,
} from "@coinzilla/db"
import { defaultLogger } from "@coinzilla/utils"
import { createOrderHistoryRepository } from "./order-history-repository.js"
import { createOrderHistoryObserver } from "./create-order-history-observer.js"
import { createRelationalOrderHistoryRepository } from "./relational-order-repository.js"
import { createFillHistoryRepository } from "./fill-history-repository.js"
import { createFillHistoryObserver } from "./create-fill-history-observer.js"
import { createHistorySyncCursorRepository } from "./history-sync-cursor-repository.js"
import { createRuntimeErrorRepository } from "./runtime-error-repository.js"
import { createRuntimeErrorObserver } from "./create-runtime-error-observer.js"
import { HARVESTER_RELATIONAL_MIGRATIONS } from "./relational-migrations.js"
import { assertHarvesterDatabaseIsolation } from "./resolve-harvester-database-filename.js"
import { resolveHarvesterPersistenceConfig } from "./architecture/persistence-config.js"
import { createHarvesterPersistenceProvider } from "./architecture/persistence-registry.js"
import { createPersistenceLifecycle } from "./architecture/persistence-lifecycle.js"
import { createPersistenceHealthStatus } from "./architecture/persistence-health.js"

function createPreparationFailureLogDetails({ error, relational } = {}) {
  const details = {
    message: relational
      ? "Relational trading history is unavailable; legacy order history remains active"
      : "Order history persistence is unavailable",
    error,
    errorName: error?.name ?? "Error",
    errorCode: error?.code ?? "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
    harvesterErrorCode: "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
    errorMessage: error?.message ?? String(error),
  }
  details.errorContext = error?.context
  details.errorStage = error?.stage ?? error?.context?.stage
  return details
}

function logPreparationFailure({ logger, error, relational = false } = {}) {
  try {
    logger?.error?.(createPreparationFailureLogDetails({
      error,
      relational,
    }))
  } catch {
    // Optional persistence diagnostics must not prevent Harvester startup.
  }
}

function hasRelationalMigration({ database, version = 1 } = {}) {
  const exists = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  ).get()
  if (!exists) {
    return false
  }
  return database.prepare(
    "SELECT 1 FROM schema_migrations WHERE version = ?",
  ).get(version) !== undefined
}

function hashLegacyRecords(database) {
  const records = database.prepare(
    "SELECT id, record FROM db_records WHERE collection = ? ORDER BY id",
  ).all("harvester_orders")
  const hash = createHash("sha256")
  for (const record of records) {
    hash.update(record.id)
    hash.update("\0")
    hash.update(record.record)
    hash.update("\0")
  }
  return {
    count: records.length,
    checksum: hash.digest("hex"),
  }
}

async function verifyMigrationBackup({ filename, expected } = {}) {
  const backupDatabase = createSqliteDatabase({
    filename,
  })
  await backupDatabase.connect()
  try {
    const integrity = backupDatabase.prepare("PRAGMA integrity_check").get()
    if (integrity?.integrity_check !== "ok") {
      throw new Error("Pre-migration SQLite backup failed its integrity check.")
    }
    const actual = hashLegacyRecords(backupDatabase)
    if (actual.count !== expected.count || actual.checksum !== expected.checksum) {
      throw new Error("Pre-migration SQLite backup does not contain the exact legacy order-history records.")
    }
  } finally {
    await backupDatabase.close()
  }
}

async function createVerifiedMigrationBackup({ database, filename } = {}) {
  if (hasRelationalMigration({ database })) {
    return null
  }
  const sourceSnapshot = hashLegacyRecords(database)
  if (sourceSnapshot.count === 0) {
    return null
  }
  const backupFilename = `${filename}.pre-relational-v1.${sourceSnapshot.checksum}.backup`
  try {
    await access(backupFilename)
    await verifyMigrationBackup({
      filename: backupFilename,
      expected: sourceSnapshot,
    })
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error
    }
    await database.backup({
      destination: backupFilename,
    })
    await verifyMigrationBackup({
      filename: backupFilename,
      expected: sourceSnapshot,
    })
  }
  return backupFilename
}

function hashRelationalHistory(database) {
  const hash = createHash("sha256")
  let count = 0
  for (const table of ["orders", "fills", "fill_commissions"]) {
    const exists = database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table)
    hash.update(table)
    hash.update("\\0")
    if (!exists) {
      continue
    }
    const rows = database.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()
    count += rows.length
    for (const row of rows) {
      hash.update(JSON.stringify(row))
      hash.update("\\0")
    }
  }
  return {
    count,
    checksum: hash.digest("hex"),
  }
}

async function verifyOrderIdentityMigrationBackup({ filename, expected } = {}) {
  const backupDatabase = createSqliteDatabase({
    filename,
  })
  await backupDatabase.connect()
  try {
    const integrity = backupDatabase.prepare("PRAGMA integrity_check").get()
    if (integrity?.integrity_check !== "ok") {
      throw new Error("Pre-order-identity SQLite backup failed its integrity check.")
    }
    const actual = hashRelationalHistory(backupDatabase)
    if (actual.count !== expected.count || actual.checksum !== expected.checksum) {
      throw new Error("Pre-order-identity SQLite backup does not contain the exact relational trading-history rows.")
    }
  } finally {
    await backupDatabase.close()
  }
}

async function createVerifiedOrderIdentityMigrationBackup({ database, filename } = {}) {
  if (
    !hasRelationalMigration({
      database,
      version: 4,
    }) ||
    hasRelationalMigration({
      database,
      version: 5,
    })
  ) {
    return null
  }
  const sourceSnapshot = hashRelationalHistory(database)
  if (sourceSnapshot.count === 0) {
    return null
  }
  const backupFilename = `${filename}.pre-relational-v5.${sourceSnapshot.checksum}.backup`
  try {
    await access(backupFilename)
    await verifyOrderIdentityMigrationBackup({
      filename: backupFilename,
      expected: sourceSnapshot,
    })
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error
    }
    await database.backup({
      destination: backupFilename,
    })
    await verifyOrderIdentityMigrationBackup({
      filename: backupFilename,
      expected: sourceSnapshot,
    })
  }
  return backupFilename
}

async function closePartialRelationalResources({
  database,
  observers,
  logger,
} = {}) {
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({
    name: "relational-database",
    close: async () => {
      if (database.state !== "closed") {
        try {
          await database.close()
        } catch (error) {
          logPreparationFailure({
            logger,
            error,
            relational: true,
          })
        }
      }
    },
  })
  for (const [index, observer] of [...observers].reverse().entries()) {
    lifecycle.register({
      name: `partial-observer-${index}`,
      close: async () => {
        try {
          await observer?.close()
        } catch (error) {
          logPreparationFailure({
            logger,
            error,
            relational: true,
          })
        }
      },
    })
  }
  await lifecycle.closeAll()
}

function createRelationalHistoryObservers({
  eventBus,
  orderRepository,
  fillRepository,
  environment,
  logger,
} = {}) {
  return {
    relationalOrderObserver: createOrderHistoryObserver({
      eventBus,
      repository: orderRepository,
      environment,
      logger,
    }),
    fillObserver: createFillHistoryObserver({
      eventBus,
      repository: fillRepository,
      environment,
      logger,
    }),
  }
}

function createRelationalHistoryRepositories({ database } = {}) {
  return {
    orderRepository: createRelationalOrderHistoryRepository({ database }),
    fillRepository: createFillHistoryRepository({ database }),
    historySyncCursorRepository: createHistorySyncCursorRepository({ database }),
  }
}

function createRuntimeErrorProjection({
  database,
  runtimeSessionId,
  errorBuffer,
  logger,
} = {}) {
  if (!errorBuffer || !runtimeSessionId) {
    return null
  }
  const repository = createRuntimeErrorRepository({
    database,
    runtimeSessionId,
  })
  return createRuntimeErrorObserver({
    repository,
    errorBuffer,
    logger,
  })
}

async function applyRelationalMigrations({ database, filename } = {}) {
  const legacyMigrationBackupFilename = await createVerifiedMigrationBackup({
    database,
    filename,
  })
  try {
    if (!hasRelationalMigration({
      database,
      version: 5,
    })) {
      await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS.slice(0, 4))
    }
  } catch (error) {
    error.stage = "RELATIONAL_MIGRATION_V1_V4"
    throw error
  }
  let orderIdentityMigrationBackupFilename
  try {
    orderIdentityMigrationBackupFilename = await createVerifiedOrderIdentityMigrationBackup({
      database,
      filename,
    })
  } catch (error) {
    error.stage = "RELATIONAL_MIGRATION_V5_BACKUP"
    throw error
  }
  try {
    await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
  } catch (error) {
    Object.assign(error, {
      stage: "RELATIONAL_MIGRATION_V5",
      migrationBackupFilename: legacyMigrationBackupFilename ?? orderIdentityMigrationBackupFilename,
      orderIdentityMigrationBackupFilename,
    })
    throw error
  }
  return {
    migrationBackupFilename: legacyMigrationBackupFilename ?? orderIdentityMigrationBackupFilename,
    orderIdentityMigrationBackupFilename,
  }
}

function createRelationalResources({
  database,
  eventBus,
  environment,
  logger,
  runtimeSessionId,
  errorBuffer,
  partialResources,
} = {}) {
  const repositories = createRelationalHistoryRepositories({ database })
  const observers = createRelationalHistoryObservers({
    eventBus,
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    environment,
    logger,
  })
  partialResources.observers = observers
  const runtimeErrorObserver = createRuntimeErrorProjection({
    database,
    runtimeSessionId,
    errorBuffer,
    logger,
  })
  partialResources.runtimeErrorObserver = runtimeErrorObserver
  return {
    ...repositories,
    ...observers,
    runtimeErrorObserver,
  }
}

async function prepareRelationalResources({
  filename,
  eventBus,
  environment,
  logger,
  runtimeSessionId,
  errorBuffer,
} = {}) {
  const relationalDatabase = createSqliteDatabase({
    filename,
    timeout: 5000,
  })
  let resources
  const partialResources = {}
  try {
    try {
      await relationalDatabase.connect()
    } catch (error) {
      error.stage = "RELATIONAL_DATABASE_CONNECT"
      throw error
    }
    const migrationBackups = await applyRelationalMigrations({
      database: relationalDatabase,
      filename,
    })
    resources = createRelationalResources({
      database: relationalDatabase,
      eventBus,
      environment,
      logger,
      runtimeSessionId,
      errorBuffer,
      partialResources,
    })
    return {
      relationalDatabase,
      ...resources,
      ...migrationBackups,
    }
  } catch (error) {
    error.stage ??= "RELATIONAL_RESOURCE_PREPARATION"
    await closePartialRelationalResources({
      database: relationalDatabase,
      observers: [
        partialResources.runtimeErrorObserver,
        partialResources.observers?.fillObserver,
        partialResources.observers?.relationalOrderObserver,
      ],
      logger,
    })
    throw error
  }
}

async function createLegacyPersistence({
  provider,
  environment,
  eventBus,
  logger,
} = {}) {
  const database = createDatabase({ provider })
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({
    name: "legacy-order-history-database",
    close: async () => {
      if (database.state !== "closed") {
        await database.close()
      }
    },
  })
  try {
    await database.connect()
    const repository = createOrderHistoryRepository({
      database,
    })
    const observer = createOrderHistoryObserver({
      eventBus,
      repository,
      environment,
      logger,
    })
    return {
      database,
      observer,
    }
  } catch (error) {
    const cleanupErrors = await lifecycle.closeAll()
    for (const cleanupError of cleanupErrors) {
      logPreparationFailure({
        logger,
        error: cleanupError,
      })
    }
    throw error
  }
}

async function preparePersistenceWithRelationalFallback({
  legacyPersistence,
  filename,
  eventBus,
  environment,
  logger,
  runtimeSessionId,
  errorBuffer,
} = {}) {
  try {
    const relational = await prepareRelationalResources({
      filename,
      eventBus,
      environment,
      logger,
      runtimeSessionId,
      errorBuffer,
    })
    return Object.freeze({
      ...legacyPersistence,
      ...relational,
      available: true,
      state: "connected",
      provider: "sqlite",
      relationalState: "connected",
      relationalError: null,
    })
  } catch (relationalError) {
    logPreparationFailure({
      logger,
      error: relationalError,
      relational: true,
    })
    return Object.freeze({
      ...legacyPersistence,
      available: true,
      state: "degraded",
      provider: "sqlite",
      relationalState: "unavailable",
      relationalDatabase: null,
      relationalOrderObserver: null,
      fillObserver: null,
      runtimeErrorObserver: null,
      orderRepository: null,
      fillRepository: null,
      historySyncCursorRepository: null,
      migrationBackupFilename: relationalError.migrationBackupFilename ?? null,
      orderIdentityMigrationBackupFilename: relationalError.orderIdentityMigrationBackupFilename ?? null,
      relationalError,
    })
  }
}

/**
 * Prepare legacy order history and its optional relational trading-history projection.
 *
 * @param {{tradingMode: string, env?: object, eventBus: object, logger?: object, persistenceConfig?: object, persistenceComposition?: object}} input
 * @returns {Promise<object|null>} Legacy persistence plus optional relational resources.
 * @throws {never} Persistence failures remain visible but do not block trading startup.
 */
function createTradingHistoryProvider({ profile, filename, persistenceComposition }) {
  const providerFactory = persistenceComposition?.createProvider
    ?? ((input) => createHarvesterPersistenceProvider({
      ...input,
      profile,
    }))
  return providerFactory({
    profileName: "tradingHistory",
    factories: {
      sqlite: () => createSqliteProvider({
        filename,
        timeout: 5000,
      }),
    },
  })
}

function createTradingHistoryHealth({ persistence, profile, persistenceComposition }) {
  const healthCode = persistence.relationalState === "unavailable"
    ? "HARVESTER_ORDER_HISTORY_RELATIONAL_UNAVAILABLE"
    : undefined
  return persistenceComposition?.reportHealth("tradingHistory", {
    state: persistence.state,
    code: healthCode,
  }) ?? createPersistenceHealthStatus({
    profile: "tradingHistory",
    provider: profile.provider,
    required: profile.required,
    state: persistence.state,
    code: healthCode,
  })
}

async function prepareConfiguredOrderHistoryPersistence({
  tradingMode,
  env,
  eventBus,
  logger,
  runtimeSessionId,
  errorBuffer,
  persistenceConfig,
  persistenceComposition,
}) {
  const profile = persistenceConfig?.tradingHistory
    ?? resolveHarvesterPersistenceConfig({ env }).tradingHistory
  if (!profile.enabled) {
    return null
  }
  const filename = await assertHarvesterDatabaseIsolation({ tradingMode,
env })
  const provider = createTradingHistoryProvider({
    profile,
    filename,
    persistenceComposition,
  })
  const legacyPersistence = await createLegacyPersistence({
    provider,
    environment: tradingMode,
    eventBus,
    logger,
  })
  const persistence = await preparePersistenceWithRelationalFallback({
    legacyPersistence,
    filename,
    eventBus,
    environment: tradingMode,
    logger,
    runtimeSessionId,
    errorBuffer,
  })
  const health = createTradingHistoryHealth({
    persistence,
    profile,
    persistenceComposition,
  })
  return Object.freeze({
    ...persistence,
    databaseName: basename(filename),
    health,
  })
}

/**
 * Prepare legacy order history and its optional relational trading-history projection.
 *
 * @param {{tradingMode: string, env?: object, eventBus: object, logger?: object, persistenceConfig?: object, persistenceComposition?: object}} input
 * @returns {Promise<object|null>} Legacy persistence plus optional relational resources.
 * @throws {never} Persistence failures remain visible but do not block trading startup.
 */
export async function prepareOrderHistoryPersistence(input = {}) {
  const {
    tradingMode,
    env = process.env,
    eventBus,
    logger = defaultLogger,
    runtimeSessionId,
    errorBuffer,
    persistenceConfig,
    persistenceComposition,
  } = input
  try {
    return await prepareConfiguredOrderHistoryPersistence({
      tradingMode,
      env,
      eventBus,
      logger,
      runtimeSessionId,
      errorBuffer,
      persistenceConfig,
      persistenceComposition,
    })
  } catch (error) {
    logPreparationFailure({ logger,
error })
    return null
  }
}
