import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { createLedgerStorageStatusReader } from "./prepare-ledger-persistence.js"

const DEFAULT_SQLITE_HEALTH_TIMEOUT_MS = 4_000

function createStoreWriteError({ errors, operation } = {}) {
  const error = new AggregateError(
    errors,
    `Ledger ${operation} did not persist to every available store`,
  )
  error.code = "LEDGER_DUAL_STORE_PERSISTENCE_FAILED"
  return error
}

async function writeToAllStores({ stores, operation, input } = {}) {
  const results = await Promise.allSettled(stores.map((store) => store[operation](input)))
  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason)
  if (errors.length > 0) {
    throw createStoreWriteError({
      errors,
      operation,
    })
  }
  return results.map((result) => result.value)
}

function minimumCursor(values) {
  if (values.some((value) => value === null || value === undefined)) {
    return null
  }
  return values.reduce((minimum, value) =>
    BigInt(value) < BigInt(minimum) ? value : minimum)
}

function minimumAvailableCursor(values) {
  const available = values.filter((value) => value !== null && value !== undefined)
  return available.length === 0 ? null : minimumCursor(available)
}

function minimumVersion(values) {
  if (values.some((value) => !Number.isSafeInteger(value))) {
    return null
  }
  return Math.min(...values)
}

function createCompositeCursorRepository({ stores } = {}) {
  const cursorRepositories = stores.map((store) => store.cursorRepository)
  const positionRepositories = stores.map((store) => store.positionRepository)
  return Object.freeze({
    get: async (input) => {
      const cursors = await Promise.all(cursorRepositories.map((repository) => repository.get(input)))
      const lastTradeId = minimumCursor(cursors.map((cursor) => cursor.lastTradeId))
      const tradeCursor = cursors.find((cursor) => cursor.lastTradeId === lastTradeId)
      return {
        lastOrderId: minimumCursor(cursors.map((cursor) => cursor.lastOrderId)),
        lastTradeId,
        lastExecutedAt: lastTradeId === null ? null : tradeCursor?.lastExecutedAt ?? null,
        reconciliationVersion: minimumVersion(cursors.map((cursor) => cursor.reconciliationVersion)),
      }
    },
    saveOrderCursor: (input) => writeToAllStores({
      stores: cursorRepositories,
      operation: "saveOrderCursor",
      input,
    }),
    saveTradeCursor: (input) => writeToAllStores({
      stores: cursorRepositories,
      operation: "saveTradeCursor",
      input,
    }),
    beginHistoryReconciliation: async (input) => {
      const updatedAt = input.updatedAt ?? new Date().toISOString()
      const scope = {
        providerIdentity: input.providerIdentity,
        environment: input.environment,
      }
      await writeToAllStores({
        stores: positionRepositories,
        operation: "beginRebuild",
        input: {
          scope,
          symbol: input.symbol,
          updatedAt,
        },
      })
      return writeToAllStores({
        stores: cursorRepositories,
        operation: "beginHistoryReconciliation",
        input: {
          ...input,
          updatedAt,
        },
      })
    },
    markHistoryReconciled: async (input) => {
      const updatedAt = input.updatedAt ?? new Date().toISOString()
      const scope = {
        providerIdentity: input.providerIdentity,
        environment: input.environment,
      }
      await writeToAllStores({
        stores: positionRepositories,
        operation: "completeRebuild",
        input: {
          scope,
          symbol: input.symbol,
          updatedAt,
          coverage: {
            complete: false,
            retentionVerified: false,
            reason: "The broker API does not expose a verifiable earliest history retention boundary.",
          },
        },
      })
      return writeToAllStores({
        stores: cursorRepositories,
        operation: "markHistoryReconciled",
        input: {
          ...input,
          updatedAt,
        },
      })
    },
  })
}

function createCompositeOrderRepository({ stores } = {}) {
  const repositories = stores.map((store) => store.orderRepository)
  return Object.freeze({
    upsertHistorical: (record) => writeToAllStores({
      stores: repositories.map((repository) => ({
        upsertHistorical: (input) => repository.upsertHistorical(input),
      })),
      operation: "upsertHistorical",
      input: record,
    }),
    findByExchangeOrderIdentity: async (input) => {
      const matches = await Promise.all(repositories.map((repository) =>
        repository.findByExchangeOrderIdentity(input)))
      const values = matches.filter((value) => value !== null && value !== undefined)
      if (new Set(values).size > 1) {
        throw new TypeError("SQLite and MongoDB disagree on a broker order client identity")
      }
      return values[0] ?? null
    },
    getOldestPendingOrderId: async (input) => {
      const cursors = await Promise.all(repositories.map((repository) =>
        repository.getOldestPendingOrderId(input)))
      return minimumAvailableCursor(cursors)
    },
    applyFillPage: (input) => writeToAllStores({
      stores: repositories,
      operation: "applyFillPage",
      input,
    }),
    listPendingOrders: async (input) => {
      const pages = await Promise.all(repositories.map((repository) =>
        repository.listPendingOrders(input)))
      const records = new Map()
      for (const page of pages) {
        for (const record of page) {
          records.set(record.id, record)
        }
      }
      return [...records.values()].sort((left, right) => {
        const leftOrderId = BigInt(left.brokerOrderId)
        const rightOrderId = BigInt(right.brokerOrderId)
        if (leftOrderId !== rightOrderId) {
          return leftOrderId < rightOrderId ? -1 : 1
        }
        return left.symbol.localeCompare(right.symbol)
      })
    },
    canRemoveReconciledTerminalOrder: async (input) => {
      const results = await Promise.all(repositories.map((repository) =>
        repository.canRemoveReconciledTerminalOrder(input)))
      return results.every((result) => result === true)
    },
    removeReconciledTerminalOrder: async (input) => {
      const allowed = await Promise.all(repositories.map((repository) =>
        repository.canRemoveReconciledTerminalOrder(input)))
      if (!allowed.every((result) => result === true)) {
        return false
      }
      return writeToAllStores({
        stores: repositories.map((repository) => ({
          removeReconciledTerminalOrder: (value) => repository.removeReconciledTerminalOrder(value),
        })),
        operation: "removeReconciledTerminalOrder",
        input,
      })
    },
  })
}

function createCompositeExecutionRepository({ stores, primary } = {}) {
  const repositories = stores.map((store) => store.executionRepository)
  return Object.freeze({
    listExecutions: (input) => primary.executionRepository.listExecutions(input),
    saveSyncStatus: (input) => writeToAllStores({
      stores: repositories,
      operation: "saveSyncStatus",
      input,
    }),
    getSyncStatus: async (input) => {
      const statuses = await Promise.all(repositories.map((repository) =>
        repository.getSyncStatus(input)))
      const primaryIndex = stores.indexOf(primary)
      const status = statuses[primaryIndex] ?? statuses.find(Boolean) ?? null
      if (!status) {
        return null
      }
      return {
        ...status,
        storeStatuses: Object.freeze(Object.fromEntries(
          stores.map((store, index) => [store.name, statuses[index]]),
        )),
      }
    },
  })
}

function createNotConfiguredStatus({ provider } = {}) {
  return Object.freeze({
    state: "not_configured",
    configured: false,
    provider,
    databaseName: null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: null,
  })
}

function createStoreStatusReader({ ledgerPersistence, sqliteStatusReader } = {}) {
  return async function getStorageStatus() {
    const [mongodb, sqlite] = await Promise.all([
      ledgerPersistence?.getStorageStatus?.() ?? createNotConfiguredStatus({ provider: "mongodb" }),
      sqliteStatusReader
        ? sqliteStatusReader()
        : createNotConfiguredStatus({ provider: "sqlite" }),
    ])
    const configured = [mongodb, sqlite].filter((status) => status.configured === true)
    const connected = configured.filter((status) => status.state === "connected")
    return Object.freeze({
      state: configured.length > 0 && connected.length === configured.length
        ? "connected"
        : connected.length > 0
          ? "degraded"
          : "unavailable",
      stores: Object.freeze({
        mongodb,
        sqlite,
      }),
      configuredStoreCount: configured.length,
      connectedStoreCount: connected.length,
    })
  }
}

function normalizePositionProjection(records) {
  return records.map((record) => ({
    marketId: record.marketId,
    summary: record.summary,
    lastOrderId: record.lastOrderId,
    lastTradeId: record.lastTradeId,
    coverage: record.coverage,
  })).sort((left, right) => left.marketId.localeCompare(right.marketId))
}

function normalizePendingProjection(records) {
  return records.map((record) => ({
    id: record.id,
    marketId: record.market?.id,
    brokerOrderId: record.brokerOrderId,
    status: record.status,
    executedQuantity: record.executedQuantity,
    reconciledFillQuantity: record.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: record.lastReconciledTradeId ?? null,
    remainingQuantity: record.remainingQuantity,
  })).sort((left, right) => left.id.localeCompare(right.id))
}

function createProjectionConvergenceReader({ stores } = {}) {
  return async function getProjectionConvergence({ providerIdentity, environment } = {}) {
    const scope = {
      providerIdentity,
      environment,
    }
    const projections = await Promise.all(stores.map(async (store) => {
      const [positions, pendingOrders] = await Promise.all([
        store.positionRepository.listPositions({ scope }),
        store.orderRepository.listPendingOrders({ providerIdentity, environment }),
      ])
      return {
        positions: normalizePositionProjection(positions),
        pendingOrders: normalizePendingProjection(pendingOrders),
      }
    }))
    const baseline = JSON.stringify(projections[0])
    const converged = projections.every((projection) => JSON.stringify(projection) === baseline)
    return Object.freeze({
      state: stores.length < 2 ? "single_store" : converged ? "converged" : "diverged",
      stores: Object.freeze(Object.fromEntries(stores.map((store, index) => [
        store.name,
        Object.freeze({
          positions: projections[index].positions.length,
          pendingOrders: projections[index].pendingOrders.length,
        }),
      ]))),
    })
  }
}

function createStores({ ledgerPersistence, orderHistoryPersistence, logger, requiredStores } = {}) {
  const stores = []
  if (requiredStores.includes("mongodb")
    && ledgerPersistence?.available === true
    && ledgerPersistence.positionRepository
    && ledgerPersistence.orderRepository
    && ledgerPersistence.cursorRepository
    && ledgerPersistence.executionRepository) {
    stores.push({
      name: "mongodb",
      ...ledgerPersistence,
    })
  }
  const database = requiredStores.includes("sqlite") ? orderHistoryPersistence?.database : null
  if (database && database.state !== "closed" && typeof database.create === "function") {
    const repositories = createLedgerHistoryRepositories({ database })
    const sqliteExecutionRepository = createLedgerExecutionRepository({ database })
    const sqliteStatusReader = createLedgerStorageStatusReader({
      database,
      databaseName: orderHistoryPersistence.databaseName ?? "harvester.db",
      timeoutMs: DEFAULT_SQLITE_HEALTH_TIMEOUT_MS,
      logger,
      providerName: "sqlite",
      required: false,
    })
    stores.push({
      name: "sqlite",
      executionRepository: sqliteExecutionRepository,
      orderRepository: repositories.orderRepository,
      cursorRepository: repositories.cursorRepository,
      positionRepository: repositories.positionRepository,
      getStorageStatus: sqliteStatusReader,
    })
  }
  return stores
}

export function createLedgerStoreCoordinator({
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores = ["mongodb", "sqlite"],
  logger,
} = {}) {
  if (!Array.isArray(requiredStores)
    || requiredStores.some((name) => !["mongodb", "sqlite"].includes(name))
    || new Set(requiredStores).size !== requiredStores.length) {
    throw new TypeError("Ledger store requirements must contain unique mongodb/sqlite store names")
  }
  const stores = createStores({
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    logger,
  })
  const missingRequiredStores = requiredStores.filter((name) =>
    !stores.some((store) => store.name === name))
  const baseStatusReader = createStoreStatusReader({
    ledgerPersistence: requiredStores.includes("mongodb") ? ledgerPersistence : null,
    orderHistoryPersistence: requiredStores.includes("sqlite") ? orderHistoryPersistence : null,
    sqliteStatusReader: stores.find((store) => store.name === "sqlite")?.getStorageStatus,
  })
  const getStorageStatus = async (input) => {
    const status = await baseStatusReader(input)
    return Object.freeze({
      ...status,
      requiredStores: Object.freeze([...requiredStores]),
      missingRequiredStores: Object.freeze([...missingRequiredStores]),
      state: missingRequiredStores.length > 0 ? "unavailable" : status.state,
    })
  }
  if (missingRequiredStores.length > 0 || stores.length === 0) {
    return Object.freeze({
      available: false,
      code: missingRequiredStores.length > 0
        ? "LEDGER_REQUIRED_STORE_UNAVAILABLE"
        : "LEDGER_STORES_DISABLED",
      missingRequiredStores: Object.freeze(missingRequiredStores),
      getStorageStatus,
    })
  }
  const primary = stores.find((store) => store.name === "mongodb") ?? stores[0]
  return Object.freeze({
    available: true,
    stores: Object.freeze(stores),
    requiredStores: Object.freeze([...requiredStores]),
    positionRepositories: Object.freeze(stores.map((store) => store.positionRepository)),
    positionRepository: primary.positionRepository,
    executionRepository: createCompositeExecutionRepository({
      stores,
      primary,
    }),
    orderRepository: createCompositeOrderRepository({ stores }),
    cursorRepository: createCompositeCursorRepository({ stores }),
    getStorageStatus,
    getProjectionConvergence: createProjectionConvergenceReader({ stores }),
  })
}
