import { basename } from "node:path"

import { createHarvesterPersistenceProvider } from "../../persistence/infrastructure/architecture/persistence-registry.js"
import { resolveLedgerSqliteFilename } from "./resolve-ledger-sqlite-filename.js"
import { unavailable } from "./ledger-storage-health.js"

function createLedgerProviderFactory({ persistenceComposition, profile }) {
  return persistenceComposition?.createProvider
    ?? ((input) => createHarvesterPersistenceProvider({
      ...input,
      profile,
    }))
}

function createMongoLedgerProvider({
  providerFactory,
  createMongoProviderFactory,
  providerName,
  env,
  persistenceComposition,
  profile,
}) {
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
        mongodb: () => createMongoProviderFactory({
          uri,
          databaseName,
        }),
      },
    }),
    databaseName,
  }
}

async function createSqliteLedgerProvider({
  providerFactory,
  env,
  tradingMode,
  createSqliteProviderFactory,
}) {
  if (tradingMode !== "testnet" && tradingMode !== "live") {
    throw Object.assign(
      new TypeError("TRADING_MODE must be explicitly testnet or live for Ledger SQLite persistence"),
      { code: "LEDGER_SQLITE_TRADING_MODE_INVALID" },
    )
  }
  const filename = await resolveLedgerSqliteFilename({
    tradingMode,
    env,
  })
  return {
    provider: providerFactory({
      profileName: "ledger",
      factories: {
        sqlite: () => createSqliteProviderFactory({
          filename,
          timeout: 5_000,
        }),
      },
    }),
    databaseName: basename(filename),
  }
}

export async function resolveLedgerProvider({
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
