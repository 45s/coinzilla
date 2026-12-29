import { compareDecimal } from "@coinzilla/utils"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { createLedgerStorageStatusReader } from "./prepare-ledger-persistence.js"
import { writeToAllStores } from "./ledger-store-write-operations.js"
import {
  createProjectionConvergenceReader,
  normalizePendingProjection,
  normalizePositionProjection,
} from "./ledger-projection-convergence.js"

const DEFAULT_SQLITE_HEALTH_TIMEOUT_MS = 4_000

function minimumCursor(values) {
  if (values.some((value) => value === null || value === undefined)) {
    return null
  }
  return values.reduce((...pair) => {
    const [minimum, value] = pair
    return BigInt(value) < BigInt(minimum) ? value : minimum
  })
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

function resolveCompositeTradeTimestamp({ cursors, lastTradeId } = {}) {
  if (lastTradeId === null) {
    return null
  }
  const timestamps = cursors
    .filter((cursor) => cursor.lastTradeId === lastTradeId)
    .map((cursor) => cursor.lastExecutedAt ?? null)
  if (new Set(timestamps).size > 1) {
    throw new TypeError("SQLite and MongoDB disagree on the execution timestamp for the same trade cursor")
  }
  return timestamps[0] ?? null
}

async function readCompositeCursor({ cursorRepositories, input } = {}) {
  const cursors = await Promise.all(cursorRepositories.map((repository) => repository.get(input)))
  const lastTradeId = minimumCursor(cursors.map((cursor) => cursor.lastTradeId))
  return {
    lastOrderId: minimumCursor(cursors.map((cursor) => cursor.lastOrderId)),
    lastTradeId,
    lastExecutedAt: resolveCompositeTradeTimestamp({
      cursors,
      lastTradeId,
    }),
    reconciliationVersion: minimumVersion(cursors.map((cursor) => cursor.reconciliationVersion)),
  }
}

function createReconciliationScope(input) {
  return {
    providerIdentity: input.providerIdentity,
    environment: input.environment,
  }
}

function choosePreservedPosition({ positions, symbol } = {}) {
  const candidates = positions.flat().filter((position) => position.symbol === symbol)
  if (candidates.length === 0) {
    return null
  }
  let selected = null
  let selectedTradeId = 0n
  for (const candidate of candidates) {
    const candidateTradeId = BigInt(candidate.lastTradeId ?? "0")
    if (selected === null || candidateTradeId > selectedTradeId) {
      selected = candidate
      selectedTradeId = candidateTradeId
    }
  }
  const selectedProjection = JSON.stringify(normalizePositionProjection({ records: [selected] }))
  for (const candidate of candidates) {
    if (candidate === selected || BigInt(candidate.lastTradeId ?? "0") !== selectedTradeId) {
      continue
    }
    if (JSON.stringify(normalizePositionProjection({ records: [candidate] })) !== selectedProjection) {
      throw new TypeError("SQLite and MongoDB disagree on the same broker position execution checkpoint")
    }
  }
  return selected
}

async function beginCompositeHistoryReconciliation({ positionStores, cursorStores, orderRepository, input } = {}) {
  const positionRepositories = positionStores.map((store) => store.repository)
  const updatedAt = input.updatedAt ?? new Date().toISOString()
  const scope = createReconciliationScope(input)
  const pendingOrders = await orderRepository.listPendingOrders(scope)
  for (const pendingOrder of pendingOrders) {
    const record = { ...pendingOrder }
    delete record.reconciliationState
    await orderRepository.upsertHistorical(record)
  }
  const existingPositions = await Promise.all(positionRepositories.map((repository) =>
    repository.listPositions({ scope })))
  const preservedPosition = choosePreservedPosition({
    positions: existingPositions,
    symbol: input.symbol,
  })
  await writeToAllStores({
    stores: positionStores,
    operation: "beginRebuild",
    input: {
      scope,
      symbol: input.symbol,
      updatedAt,
      preservedPosition,
    },
  })
  return writeToAllStores({
    stores: cursorStores,
    operation: "beginHistoryReconciliation",
    input: {
      ...input,
      updatedAt,
    },
  })
}

async function markCompositeHistoryReconciled({ positionStores, cursorStores, input } = {}) {
  const version = input.version ?? 1
  const updatedAt = input.updatedAt ?? new Date().toISOString()
  const scope = createReconciliationScope(input)
  await writeToAllStores({
    stores: positionStores,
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
    stores: cursorStores,
    operation: "markHistoryReconciled",
    input: {
      ...input,
      version,
      updatedAt,
    },
  })
}

function createCompositeCursorRepository({ stores, orderRepository } = {}) {
  const cursorStores = stores.map((store) => ({
    name: store.name,
    repository: store.cursorRepository,
  }))
  const cursorRepositories = cursorStores.map((store) => store.repository)
  const positionStores = stores.map((store) => ({
    name: store.name,
    repository: store.positionRepository,
  }))
  return Object.freeze({
    get: (input) => readCompositeCursor({
      cursorRepositories,
      input,
    }),
    saveOrderCursor: (input) => writeToAllStores({
      stores: cursorStores,
      operation: "saveOrderCursor",
      input,
    }),
    saveTradeCursor: (input) => writeToAllStores({
      stores: cursorStores,
      operation: "saveTradeCursor",
      input,
    }),
    beginHistoryReconciliation: (input) => beginCompositeHistoryReconciliation({
      positionStores,
      cursorStores,
      orderRepository,
      input,
    }),
    markHistoryReconciled: (input) => markCompositeHistoryReconciled({
      positionStores,
      cursorStores,
      input,
    }),
  })
}

async function findConsistentOrderIdentity({ repositories, input } = {}) {
  const matches = await Promise.all(repositories.map((repository) =>
    repository.findByExchangeOrderIdentity(input)))
  const values = matches.filter((value) => value !== null && value !== undefined)
  if (new Set(values).size > 1) {
    throw new TypeError("SQLite and MongoDB disagree on a broker order client identity")
  }
  return values[0] ?? null
}

async function getOldestPendingOrderId({ repositories, input } = {}) {
  const cursors = await Promise.all(repositories.map((repository) =>
    repository.getOldestPendingOrderId(input)))
  return minimumAvailableCursor(cursors)
}

function comparePendingOrders(orders = []) {
  const [left, right] = orders
  const leftOrderId = BigInt(left.brokerOrderId)
  const rightOrderId = BigInt(right.brokerOrderId)
  if (leftOrderId !== rightOrderId) {
    return leftOrderId < rightOrderId ? -1 : 1
  }
  return left.symbol.localeCompare(right.symbol)
}

function getOrderSnapshotTimestamp(record) {
  for (const value of [record.lastSourceEventTimestamp, record.updatedAt, record.lastSeenAt]) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value
    }
    const timestamp = Date.parse(value ?? "")
    if (Number.isFinite(timestamp)) {
      return timestamp
    }
  }
  return 0
}

function chooseNewestPendingOrder({ current, candidate } = {}) {
  const currentSourceTime = Date.parse(current.lastSourceEventTimestamp ?? "")
  const candidateSourceTime = Date.parse(candidate.lastSourceEventTimestamp ?? "")
  if (Number.isFinite(currentSourceTime) && Number.isFinite(candidateSourceTime)
    && currentSourceTime !== candidateSourceTime) {
    return candidateSourceTime > currentSourceTime ? candidate : current
  }
  const currentUpdatedAt = getOrderSnapshotTimestamp(current)
  const candidateUpdatedAt = getOrderSnapshotTimestamp(candidate)
  if (currentUpdatedAt !== candidateUpdatedAt) {
    return candidateUpdatedAt > currentUpdatedAt ? candidate : current
  }
  const reconciledFillComparison = compareDecimal({
    left: String(current.reconciledFillQuantity ?? "0"),
    right: String(candidate.reconciledFillQuantity ?? "0"),
  })
  if (reconciledFillComparison !== 0) {
    return reconciledFillComparison > 0 ? current : candidate
  }
  if (JSON.stringify(normalizePendingProjection({ records: [current] }))
    !== JSON.stringify(normalizePendingProjection({ records: [candidate] }))) {
    throw new TypeError("SQLite and MongoDB disagree on an unresolved order at the same broker/reconciliation checkpoint")
  }
  return current
}

async function listMergedPendingOrders({ repositories, input } = {}) {
  const pages = await Promise.all(repositories.map((repository) =>
    repository.listPendingOrders(input)))
  const records = new Map()
  for (const page of pages) {
    for (const record of page) {
      const current = records.get(record.id)
      records.set(record.id, current
        ? chooseNewestPendingOrder({
          current,
          candidate: record,
        })
        : record)
    }
  }
  return [...records.values()].sort((...orders) => comparePendingOrders(orders))
}

async function removePendingOrderFromAllStores({ stores, input } = {}) {
  const allowed = await Promise.all(stores.map(({ repository }) =>
    repository.canRemoveReconciledTerminalOrder(input)))
  if (!allowed.every((result) => result === true)) {
    return false
  }
  return writeToAllStores({
    stores,
    operation: "removeReconciledTerminalOrder",
    input,
  })
}

function createCompositeOrderRepository({ stores } = {}) {
  const repositories = stores.map((store) => store.orderRepository)
  const orderStores = stores.map((store) => ({
    name: store.name,
    repository: store.orderRepository,
  }))
  return Object.freeze({
    upsertHistorical: (input) => writeToAllStores({
      stores: orderStores,
      operation: "upsertHistorical",
      input,
    }),
    findByExchangeOrderIdentity: (input) => findConsistentOrderIdentity({
      repositories,
      input,
    }),
    getOldestPendingOrderId: (input) => getOldestPendingOrderId({
      repositories,
      input,
    }),
    applyFillPage: (input) => writeToAllStores({
      stores: orderStores,
      operation: "applyFillPage",
      input,
    }),
    listPendingOrders: (input) => listMergedPendingOrders({
      repositories,
      input,
    }),
    canRemoveReconciledTerminalOrder: async (input) => {
      const results = await Promise.all(repositories.map((repository) =>
        repository.canRemoveReconciledTerminalOrder(input)))
      return results.every((result) => result === true)
    },
    removeReconciledTerminalOrder: (input) => removePendingOrderFromAllStores({
      stores: orderStores,
      input,
    }),
  })
}

function createCompositeExecutionRepository({ stores, primary } = {}) {
  const repositories = stores.map((store) => store.executionRepository)
  const executionStores = stores.map((store) => ({
    name: store.name,
    repository: store.executionRepository,
  }))
  return Object.freeze({
    listExecutions: (input) => primary.executionRepository.listExecutions(input),
    saveSyncStatus: (input) => writeToAllStores({
      stores: executionStores,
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
          stores.map((...entry) => {
            const [store, index] = entry
            return [store.name, statuses[index]]
          }),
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

function resolveStoreHealthState({ configured, connected } = {}) {
  if (configured.length === 0 || connected.length === 0) {
    return "unavailable"
  }
  return connected.length === configured.length ? "connected" : "degraded"
}

function createUnavailableRequiredStoreStatus({ provider, databaseName } = {}) {
  return Object.freeze({
    state: "unavailable",
    configured: true,
    provider,
    databaseName: databaseName ?? null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: "LEDGER_REQUIRED_STORE_UNAVAILABLE",
    failedOperation: "initialize",
    diagnostic: null,
  })
}

function createStoreStatusReader({ ledgerPersistence, orderHistoryPersistence, sqliteStatusReader, requiredStores = [] } = {}) {
  return async function getStorageStatus() {
    const [mongodb, sqlite] = await Promise.all([
      ledgerPersistence?.getStorageStatus?.()
        ?? (requiredStores.includes("mongodb")
          ? createUnavailableRequiredStoreStatus({
            provider: "mongodb",
            databaseName: ledgerPersistence?.databaseName,
          })
          : createNotConfiguredStatus({ provider: "mongodb" })),
      sqliteStatusReader
        ? sqliteStatusReader()
        : orderHistoryPersistence?.getStorageStatus?.()
          ?? (requiredStores.includes("sqlite")
            ? createUnavailableRequiredStoreStatus({
              provider: "sqlite",
              databaseName: orderHistoryPersistence?.databaseName,
            })
            : createNotConfiguredStatus({ provider: "sqlite" })),
    ])
    const configured = [mongodb, sqlite].filter((status) => status.configured === true)
    const connected = configured.filter((status) => status.state === "connected")
    return Object.freeze({
      state: resolveStoreHealthState({
        configured,
        connected,
      }),
      stores: Object.freeze({
        mongodb,
        sqlite,
      }),
      configuredStoreCount: configured.length,
      connectedStoreCount: connected.length,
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

function resolveCoordinatorStoreHealthState({ status, stores, missingRequiredStores } = {}) {
  if (missingRequiredStores.length === 0) {
    return status.state
  }
  return stores.length > 0 ? "degraded" : "unavailable"
}

function assertRequiredStoreConfiguration({ requiredStores } = {}) {
  const validStores = Array.isArray(requiredStores)
    && requiredStores.every((name) => ["mongodb", "sqlite"].includes(name))
    && new Set(requiredStores).size === requiredStores.length
  if (!validStores) {
    throw new TypeError("Ledger store requirements must contain unique mongodb/sqlite store names")
  }
}

function resolveMissingRequiredStores({ requiredStores, stores } = {}) {
  return requiredStores.filter((name) => !stores.some((store) => store.name === name))
}

function createCoordinatorStorageStatusReader({
  baseStatusReader,
  requiredStores,
  missingRequiredStores,
  stores,
} = {}) {
  return async function getStorageStatus(input) {
    const status = await baseStatusReader(input)
    return Object.freeze({
      ...status,
      requiredStores: Object.freeze([...requiredStores]),
      missingRequiredStores: Object.freeze([...missingRequiredStores]),
      state: resolveCoordinatorStoreHealthState({
        status,
        stores,
        missingRequiredStores,
      }),
    })
  }
}

function createUnavailableStoreCoordinator({ missingRequiredStores, getStorageStatus } = {}) {
  return Object.freeze({
    available: false,
    code: missingRequiredStores.length > 0
      ? "LEDGER_REQUIRED_STORE_UNAVAILABLE"
      : "LEDGER_STORES_DISABLED",
    missingRequiredStores: Object.freeze([...missingRequiredStores]),
    getStorageStatus,
  })
}

function createAvailableStoreCoordinator({ stores, requiredStores, missingRequiredStores, getStorageStatus } = {}) {
  const primary = stores.find((store) => store.name === "mongodb") ?? stores[0]
  const positionRepositories = stores.map((store) => store.positionRepository)
  const orderRepository = createCompositeOrderRepository({ stores })
  const cursorRepository = createCompositeCursorRepository({
    stores,
    orderRepository,
  })
  return Object.freeze({
    available: true,
    code: missingRequiredStores.length > 0 ? "LEDGER_REQUIRED_STORE_UNAVAILABLE" : null,
    stores: Object.freeze(stores),
    requiredStores: Object.freeze([...requiredStores]),
    missingRequiredStores: Object.freeze([...missingRequiredStores]),
    positionRepositories: Object.freeze(positionRepositories),
    positionRepository: primary.positionRepository,
    executionRepository: createCompositeExecutionRepository({
      stores,
      primary,
    }),
    orderRepository,
    cursorRepository,
    getStorageStatus,
    getProjectionConvergence: createProjectionConvergenceReader({ stores }),
  })
}

export function createLedgerStoreCoordinator({
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores = ["mongodb"],
  logger,
} = {}) {
  assertRequiredStoreConfiguration({ requiredStores })
  const stores = createStores({
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    logger,
  })
  const missingRequiredStores = resolveMissingRequiredStores({
    requiredStores,
    stores,
  })
  const baseStatusReader = createStoreStatusReader({
    ledgerPersistence: requiredStores.includes("mongodb") ? ledgerPersistence : null,
    orderHistoryPersistence: requiredStores.includes("sqlite") ? orderHistoryPersistence : null,
    sqliteStatusReader: stores.find((store) => store.name === "sqlite")?.getStorageStatus,
    requiredStores,
  })
  const getStorageStatus = createCoordinatorStorageStatusReader({
    baseStatusReader,
    requiredStores,
    missingRequiredStores,
    stores,
  })
  if (stores.length === 0) {
    return createUnavailableStoreCoordinator({
      missingRequiredStores,
      getStorageStatus,
    })
  }
  return createAvailableStoreCoordinator({
    stores,
    requiredStores,
    missingRequiredStores,
    getStorageStatus,
  })
}
