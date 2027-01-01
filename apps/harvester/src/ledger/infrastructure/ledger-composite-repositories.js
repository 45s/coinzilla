import { compareDecimal } from "@coinzilla/utils"
import { writeToAllStores } from "./ledger-store-write-operations.js"
import { normalizePendingProjection, normalizePositionProjection } from "./ledger-projection-convergence.js"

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

export function createCompositeCursorRepository({ stores, orderRepository } = {}) {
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

export function createCompositeOrderRepository({ stores } = {}) {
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

export function createCompositeExecutionRepository({ stores, primary } = {}) {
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
