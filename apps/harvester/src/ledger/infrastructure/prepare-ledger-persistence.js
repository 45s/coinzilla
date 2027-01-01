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

import { resolveLedgerProvider } from "./resolve-ledger-provider.js"
import { createLedgerPersistenceResources } from "./create-ledger-persistence-resources.js"
import { createLedgerPreparationFailure } from "./ledger-preparation-failure.js"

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
