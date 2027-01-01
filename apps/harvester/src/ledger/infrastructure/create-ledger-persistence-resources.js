import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { assertLedgerExecutionRepository } from "../application/ports/ledger-execution-repository.js"
import { assertLedgerOrderHistoryRepository } from "../application/ports/ledger-order-history-repository.js"
import { assertLedgerHistoryCursorRepository } from "../application/ports/ledger-history-cursor-repository.js"
import { createPersistenceHealthStatus } from "../../persistence/infrastructure/architecture/persistence-health.js"
import { createStorageStatusReader } from "./ledger-storage-health.js"

export function createLedgerPersistenceResources({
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
