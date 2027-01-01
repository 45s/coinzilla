import { basename } from "node:path"
import { createDatabase, createMongoProvider, createSqliteProvider } from "@coinzilla/db"
import { defaultLogger } from "@coinzilla/utils"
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
import { createStorageStatusReader, unavailable } from "./ledger-storage-health.js"
import { describeProcessError } from "./ledger-storage-health-errors.js"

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
