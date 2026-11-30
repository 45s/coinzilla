import { createDatabase, createMongoProvider } from "@coinzilla/db"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"

function unavailable(code) {
  return Object.freeze({
    available: false,
    code,
    close: async () => {},
  })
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
} = {}) {
  const uri = env.HARVESTER_LEDGER_MONGODB_URI
  if (typeof uri !== "string" || uri.trim() === "") {
    return unavailable("LEDGER_MONGODB_NOT_CONFIGURED")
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
    return Object.freeze({
      available: true,
      executionRepository,
      orderRepository: repositories.orderRepository,
      cursorRepository: repositories.cursorRepository,
      close: async () => database.close(),
    })
  } catch (error) {
    try {
      await database?.close()
    } catch {
      // Preserve the original MongoDB preparation failure.
    }
    return unavailable(error?.code ?? "LEDGER_MONGODB_UNAVAILABLE")
  }
}
