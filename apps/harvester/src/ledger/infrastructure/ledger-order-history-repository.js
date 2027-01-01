import { DatabaseConflictError } from "@coinzilla/db"
import { addDecimal, assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { OrderHistoryIntegrityError } from "../../domain/order-history/order-history-errors.js"
import { mergeOrderHistoryRecords } from "../../domain/order-history/order-history-transition.js"
import { requireString, resolveAccountIdentity, resolveIdentity } from "./ledger-history-identity.js"
import { normalizeCursor } from "./ledger-history-cursor-values.js"

const ORDER_COLLECTION = "ledger_orders"
const PENDING_ORDER_STATUSES = new Set(["NEW", "OPEN", "PENDING", "PARTIALLY_FILLED", "UNKNOWN"])
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "CANCELLED", "EXPIRED", "REJECTED", "EXPIRED_IN_MATCH"])

function compareBrokerOrderIds(orders = []) {
  const [left, right] = orders
  const leftId = BigInt(left.brokerOrderId)
  const rightId = BigInt(right.brokerOrderId)
  if (leftId === rightId) {
    return left.symbol.localeCompare(right.symbol)
  }
  return leftId < rightId ? -1 : 1
}





function createOrderIdentityError({ field, record, brokerOrderId } = {}) {
  return new OrderHistoryIntegrityError({
    field,
    providerInstanceId: record.providerInstanceId,
    accountId: record.accountId,
    clientOrderId: record.clientOrderId ?? null,
    brokerOrderId: brokerOrderId ?? record.brokerOrderId ?? null,
    symbol: record.symbol,
    marketId: record.market.id,
  })
}

async function assertClientOrderIdentityUnique({
  database,
  record,
  excludeRecordId,
} = {}) {
  const { clientOrderId } = record
  if (typeof clientOrderId !== "string" || clientOrderId.trim() === "") {
    return
  }
  const candidates = await database.readMany({
    collection: ORDER_COLLECTION,
    query: {
      filter: {
        ...createOrderFilter(record),
        clientOrderId,
      },
    },
  })
  const conflict = candidates.find((candidate) =>
    candidate.id !== excludeRecordId
    && candidate.market?.id === record.market?.id
    && candidate.brokerOrderId !== record.brokerOrderId)
  if (!conflict) {
    return
  }
  throw new OrderHistoryIntegrityError({
    field: "clientOrderIdConflict",
    providerInstanceId: record.providerInstanceId,
    providerType: record.providerType,
    accountId: record.accountId,
    environment: record.environment,
    marketId: record.market.id,
    symbol: record.symbol,
    clientOrderId,
    existingBrokerOrderId: conflict.brokerOrderId,
    incomingBrokerOrderId: record.brokerOrderId,
    reconciliationDecision: "rejected",
    recoverable: false,
  })
}

async function mergeAndUpdateOrder({ database, record, current } = {}) {
  await assertClientOrderIdentityUnique({
    database,
    record,
    excludeRecordId: current.id,
  })
  const mergedHistory = mergeOrderHistoryRecords({
    current,
    candidate: record,
  })
  const merged = {
    ...mergedHistory,
    reconciledFillQuantity: current.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: current.lastReconciledTradeId ?? null,
  }
  if (mergedHistory === current) {
    return current
  }
  const changes = { ...merged }
  delete changes.id
  const updated = await database.update({
    collection: ORDER_COLLECTION,
    id: current.id,
    changes,
  })
  if (!updated) {
    throw createOrderIdentityError({
      field: "record",
      record,
    })
  }
  return updated
}

async function upsertHistoricalOrder({ database, record } = {}) {
  if (!record || typeof record.id !== "string" || record.id.trim() === "") {
    throw new TypeError("Ledger order history requires a stable record ID")
  }
  const normalizedRecord = {
    ...record,
    reconciledFillQuantity: record.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: record.lastReconciledTradeId ?? null,
  }
  const current = await database.readOne({
    collection: ORDER_COLLECTION,
    id: record.id,
  })
  if (current) {
    return mergeAndUpdateOrder({
      database,
      record: normalizedRecord,
      current,
    })
  }
  await assertClientOrderIdentityUnique({
    database,
    record: normalizedRecord,
  })
  try {
    return await database.create({
      collection: ORDER_COLLECTION,
      record: normalizedRecord,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    const concurrent = await database.readOne({
      collection: ORDER_COLLECTION,
      id: record.id,
    })
    if (!concurrent) {
      throw error
    }
    return mergeAndUpdateOrder({
      database,
      record: normalizedRecord,
      current: concurrent,
    })
  }
}

function groupFillsByBrokerOrder(fills) {
  const groups = new Map()
  for (const fill of fills) {
    const key = JSON.stringify([
      fill.environment,
      fill.providerType,
      fill.providerInstanceId,
      fill.accountId,
      fill.market?.id,
      String(fill.brokerOrderId),
    ])
    const group = groups.get(key) ?? {
      environment: fill.environment,
      providerType: fill.providerType,
      providerInstanceId: fill.providerInstanceId,
      accountId: fill.accountId,
      marketId: fill.market?.id,
      brokerOrderId: String(fill.brokerOrderId),
      fills: [],
    }
    group.fills.push(fill)
    groups.set(key, group)
  }
  return groups.values()
}

async function findOrderForFillGroup({ database, group } = {}) {
  const records = await database.readMany({
    collection: ORDER_COLLECTION,
    query: {
      filter: {
        environment: group.environment,
        providerType: group.providerType,
        providerInstanceId: group.providerInstanceId,
        accountId: group.accountId,
      },
    },
  })
  const matches = records.filter((record) =>
    record.market?.id === group.marketId
    && record.brokerOrderId === group.brokerOrderId)
  if (matches.length > 1) {
    throw createOrderIdentityError({
      field: "exchangeOrderIdAmbiguous",
      record: matches[0],
      brokerOrderId: group.brokerOrderId,
    })
  }
  const [current] = matches
  return current ?? null
}

function selectUnreconciledFills({ current, group } = {}) {
  const cursor = current.lastReconciledTradeId === null
    || current.lastReconciledTradeId === undefined
    ? null
    : normalizeCursor({
      value: current.lastReconciledTradeId,
      field: "lastReconciledTradeId",
    })
  return group.fills.filter((fill) =>
    cursor === null || BigInt(fill.tradeId) > BigInt(cursor))
}

function sumFillQuantity(fills) {
  let total = "0"
  for (const fill of fills) {
    assertDecimalString({
      value: fill.quantity?.amount,
      field: "fill.quantity.amount",
    })
    total = addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }
  return total
}

async function applyOrderFillGroup({ database, group } = {}) {
  const current = await findOrderForFillGroup({
    database,
    group,
  })
  if (!current) {
    return {
      ordersUpdated: 0,
      fillsReconciled: 0,
    }
  }
  const newFills = selectUnreconciledFills({
    current,
    group,
  })
  if (newFills.length === 0) {
    return {
      ordersUpdated: 0,
      fillsReconciled: 0,
    }
  }
  const addedQuantity = sumFillQuantity(newFills)
  const lastFill = newFills.at(-1)
  const nextQuantity = addDecimal({
    left: current.reconciledFillQuantity ?? "0",
    right: addedQuantity,
  })
  const updated = await database.update({
    collection: ORDER_COLLECTION,
    id: current.id,
    changes: {
      reconciledFillQuantity: nextQuantity,
      lastReconciledTradeId: String(lastFill.tradeId),
    },
  })
  if (!updated) {
    throw new Error("Ledger order disappeared while applying its broker fill aggregate")
  }
  return {
    ordersUpdated: 1,
    fillsReconciled: newFills.length,
  }
}

async function applyOrderFillPage({ database, fills } = {}) {
  if (!Array.isArray(fills) || fills.length === 0) {
    return {
      ordersUpdated: 0,
      fillsReconciled: 0,
    }
  }
  let ordersUpdated = 0
  let fillsReconciled = 0
  for (const group of groupFillsByBrokerOrder(fills)) {
    const result = await applyOrderFillGroup({
      database,
      group,
    })
    ordersUpdated += result.ordersUpdated
    fillsReconciled += result.fillsReconciled
  }
  return {
    ordersUpdated,
    fillsReconciled,
  }
}

async function findByExchangeOrderIdentity({
  database,
  providerIdentity,
  environment,
  marketId,
  brokerOrderId,
} = {}) {
  const identity = resolveAccountIdentity({
    providerIdentity,
    environment,
  })
  const targetMarketId = requireString({
    value: marketId,
    field: "marketId",
  })
  const targetBrokerOrderId = requireString({
    value: brokerOrderId,
    field: "brokerOrderId",
  })
  const records = await database.readMany({
    collection: ORDER_COLLECTION,
    query: {
      filter: {
        environment: identity.environment,
        providerType: identity.providerType,
        providerInstanceId: identity.providerInstanceId,
        accountId: identity.accountId,
      },
    },
  })
  const matches = records.filter((record) =>
    record.market?.id === targetMarketId && record.brokerOrderId === targetBrokerOrderId)
  if (matches.length > 1) {
    throw createOrderIdentityError({
      field: "exchangeOrderIdAmbiguous",
      record: matches[0],
      brokerOrderId: targetBrokerOrderId,
    })
  }
  return matches[0]?.clientOrderId ?? null
}

function isTerminalOrderFullyReconciled(current) {
  if (!TERMINAL_ORDER_STATUSES.has(current.status)) {
    return false
  }
  if (typeof current.executedQuantity !== "string"
    || typeof current.reconciledFillQuantity !== "string") {
    return false
  }
  assertDecimalString({
    value: current.executedQuantity,
    field: "order.executedQuantity",
  })
  assertDecimalString({
    value: current.reconciledFillQuantity,
    field: "order.reconciledFillQuantity",
  })
  return compareDecimal({
    left: current.executedQuantity,
    right: current.reconciledFillQuantity,
  }) === 0
}

function assertTerminalOrderIdentity({ current, record } = {}) {
  const sameIdentity = current.market?.id === record.market?.id
    && current.brokerOrderId === record.brokerOrderId
    && current.providerType === record.providerType
    && current.providerInstanceId === record.providerInstanceId
    && current.accountId === record.accountId
    && current.environment === record.environment
  if (!sameIdentity) {
    throw createOrderIdentityError({
      field: "terminalOrderIdentity",
      record: current,
      brokerOrderId: record.brokerOrderId,
    })
  }
}

async function canRemoveReconciledTerminalOrder({ database, record, fillsReconciled } = {}) {
  if (fillsReconciled !== true || !record?.id) {
    return false
  }
  const current = await database.readOne({
    collection: ORDER_COLLECTION,
    id: record.id,
  })
  if (!current) {
    return true
  }
  if (!isTerminalOrderFullyReconciled(current)) {
    return false
  }
  assertTerminalOrderIdentity({
    current,
    record,
  })
  return true
}

async function removeReconciledTerminalOrder({ database, record, fillsReconciled } = {}) {
  const allowed = await canRemoveReconciledTerminalOrder({
    database,
    record,
    fillsReconciled,
  })
  if (!allowed) {
    return false
  }
  const current = await database.readOne({
    collection: ORDER_COLLECTION,
    id: record.id,
  })
  if (!current) {
    return false
  }
  return database.delete({
    collection: ORDER_COLLECTION,
    id: record.id,
  })
}

async function listPendingOrders({ database, providerIdentity, environment } = {}) {
  const identity = resolveAccountIdentity({
    providerIdentity,
    environment,
  })
  const records = await database.readMany({
    collection: ORDER_COLLECTION,
    query: {
      filter: identity,
    },
  })
  return records.map((record) => ({
    ...record,
    reconciliationState: PENDING_ORDER_STATUSES.has(record.status)
      ? "pending"
      : "awaiting_fill_reconciliation",
  })).sort((...orders) => compareBrokerOrderIds(orders))
}

async function getOldestPendingOrderId({ database, providerIdentity, environment, symbol } = {}) {
  const identity = resolveIdentity({
    providerIdentity,
    environment,
    symbol,
  })
  const records = await database.readMany({
    collection: ORDER_COLLECTION,
    query: {
      filter: createOrderFilter(identity),
    },
  })
  const pending = records.filter((record) =>
    typeof record.brokerOrderId === "string"
      && record.symbol === identity.symbol
      && (PENDING_ORDER_STATUSES.has(record.status)
        || compareDecimal({ left: String(record.executedQuantity ?? "0"),
right: String(record.reconciledFillQuantity ?? "0") }) !== 0))
  if (pending.length === 0) {
    return null
  }
  pending.sort((...orders) => compareBrokerOrderIds(orders))
  return pending[0].brokerOrderId
}

function createOrderFilter(identity) {
  return {
    environment: identity.environment,
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    symbol: identity.symbol,
  }
}

export function createOrderHistoryRepository({ database } = {}) {
  return Object.freeze({
    upsertHistorical: (record) => upsertHistoricalOrder({
      database,
      record,
    }),
    findByExchangeOrderIdentity: (input) => findByExchangeOrderIdentity({
      database,
      ...input,
    }),
    getOldestPendingOrderId: (input) => getOldestPendingOrderId({
      database,
      ...input,
    }),
    listPendingOrders: (input) => listPendingOrders({
      database,
      ...input,
    }),
    applyFillPage: (input) => applyOrderFillPage({
      database,
      ...input,
    }),
    canRemoveReconciledTerminalOrder: (input) => canRemoveReconciledTerminalOrder({
      database,
      ...input,
    }),
    removeReconciledTerminalOrder: (input) => removeReconciledTerminalOrder({
      database,
      ...input,
    }),
  })
}
