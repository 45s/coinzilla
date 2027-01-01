import { DatabaseConflictError } from "@coinzilla/db"
import { requireString, resolveIdentity } from "./ledger-history-identity.js"
import { normalizeCursor } from "./ledger-history-cursor-values.js"

const CURSOR_COLLECTION = "ledger_history_sync_cursors"

function createCursorId(identity) {
  return JSON.stringify([
    identity.environment,
    identity.providerInstanceId,
    identity.providerType,
    identity.accountId,
    identity.symbol,
  ])
}


function validateLastExecutedAt(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Ledger history cursor lastExecutedAt must be a non-negative safe integer")
  }
  return value
}

function validateUpdatedAt(updatedAt) {
  const value = requireString({
    value: updatedAt,
    field: "updatedAt",
  })
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
    throw new TypeError("Ledger history cursor updatedAt must be canonical UTC ISO-8601")
  }
  return value
}

function createCursorRecord({ identity, lastOrderId, lastTradeId, lastExecutedAt, reconciliationVersion = null, updatedAt } = {}) {
  return {
    id: createCursorId(identity),
    ...identity,
    lastOrderId,
    lastTradeId,
    lastExecutedAt,
    reconciliationVersion,
    updatedAt,
  }
}

function chooseCursorValue({ currentValue, nextValue }) {
  if (currentValue !== null && nextValue !== null
    && BigInt(currentValue) > BigInt(nextValue)) {
    return currentValue
  }
  return nextValue
}

function mergeConcurrentCursorRecord({ record, latest, cursorField } = {}) {
  const latestValue = latest[cursorField] ?? null
  const value = chooseCursorValue({
    currentValue: latestValue,
    nextValue: record[cursorField],
  })
  const incomingTradeCursorIsNewer = cursorField === "lastTradeId"
    && (latestValue === null || BigInt(record.lastTradeId) > BigInt(latestValue))
  return {
    ...record,
    lastOrderId: cursorField === "lastOrderId" ? value : latest.lastOrderId ?? null,
    lastTradeId: cursorField === "lastTradeId" ? value : latest.lastTradeId ?? null,
    lastExecutedAt: incomingTradeCursorIsNewer
      ? record.lastExecutedAt
      : latest.lastExecutedAt ?? null,
    reconciliationVersion: latest.reconciliationVersion ?? record.reconciliationVersion ?? null,
  }
}

async function persistCursorRecord({ database, record, existing, cursorField } = {}) {
  if (existing) {
    const changes = { ...record }
    delete changes.id
    return database.update({
      collection: CURSOR_COLLECTION,
      id: record.id,
      changes,
    })
  }
  try {
    return await database.create({
      collection: CURSOR_COLLECTION,
      record,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    const latest = await database.readOne({
      collection: CURSOR_COLLECTION,
      id: record.id,
    })
    if (!latest) {
      throw error
    }
    const merged = mergeConcurrentCursorRecord({
      record,
      latest,
      cursorField,
    })
    const changes = { ...merged }
    delete changes.id
    return database.update({
      collection: CURSOR_COLLECTION,
      id: record.id,
      changes,
    })
  }
}
function resolveCursorFieldValue({ cursorField, targetField, nextValue, existing }) {
  return cursorField === targetField
    ? nextValue
    : existing?.[targetField] ?? null
}

function resolveCursorLastExecutedAt({ cursorField, currentValue, nextValue, existing, input }) {
  if (cursorField !== "lastTradeId") {
    return existing?.lastExecutedAt ?? null
  }
  const advancesTradeCursor = currentValue === null || BigInt(nextValue) > BigInt(currentValue)
  return advancesTradeCursor
    ? validateLastExecutedAt(input.lastExecutedAt)
    : existing?.lastExecutedAt ?? null
}

function createCursorRecordForSave({ identity, input, existing, cursorField, value, updatedAt } = {}) {
  const currentValue = existing?.[cursorField] ?? null
  const nextValue = chooseCursorValue({
    currentValue,
    nextValue: value,
  })
  return createCursorRecord({
    identity,
    lastOrderId: resolveCursorFieldValue({
      cursorField,
      targetField: "lastOrderId",
      nextValue,
      existing,
    }),
    lastTradeId: resolveCursorFieldValue({
      cursorField,
      targetField: "lastTradeId",
      nextValue,
      existing,
    }),
    lastExecutedAt: resolveCursorLastExecutedAt({
      cursorField,
      currentValue,
      nextValue,
      existing,
      input,
    }),
    reconciliationVersion: existing?.reconciliationVersion,
    updatedAt,
  })
}

async function saveCursor({ database, input, cursorField } = {}) {
  const identity = resolveIdentity(input)
  const value = normalizeCursor({
    value: input[cursorField],
    field: cursorField,
  })
  if (value === null) {
    throw new TypeError("Ledger history cursor values cannot be null when saving")
  }
  const updatedAt = validateUpdatedAt(input.updatedAt)
  const id = createCursorId(identity)
  const existing = await database.readOne({
    collection: CURSOR_COLLECTION,
    id,
  })
  const record = createCursorRecordForSave({
    identity,
    input,
    existing,
    cursorField,
    value,
    updatedAt,
  })
  return persistCursorRecord({
    database,
    record,
    existing,
    cursorField,
  })
}
async function getCursor({ database, input } = {}) {
  const identity = resolveIdentity(input)
  const record = await database.readOne({
    collection: CURSOR_COLLECTION,
    id: createCursorId(identity),
  })
  return {
    lastOrderId: record?.lastOrderId ?? null,
    lastTradeId: record?.lastTradeId ?? null,
    lastExecutedAt: record?.lastExecutedAt ?? null,
    reconciliationVersion: record?.reconciliationVersion ?? null,
  }
}

function isCursorConflict(error) {
  return error instanceof DatabaseConflictError || error?.code === "DB_RECORD_CONFLICT"
}

async function persistReconciliationCursor({ database, record, existing, mode, version }) {
  const { id } = record
  if (existing) {
    const changes = { ...record }
    delete changes.id
    const updated = await database.update({
      collection: CURSOR_COLLECTION,
      id,
      changes,
    })
    if (!updated) {
      throw new Error(`Ledger history checkpoint disappeared while ${mode} reconciliation`)
    }
    return updated
  }
  try {
    return await database.create({
      collection: CURSOR_COLLECTION,
      record,
    })
  } catch (error) {
    if (!isCursorConflict(error)) {
      throw error
    }
    const latest = await database.readOne({
      collection: CURSOR_COLLECTION,
      id,
    })
    if (!latest) {
      throw error
    }
    const changes = { ...record }
    if (mode === "completing") {
      changes.lastOrderId = latest.lastOrderId ?? record.lastOrderId
      changes.lastTradeId = latest.lastTradeId ?? record.lastTradeId
      changes.lastExecutedAt = latest.lastExecutedAt ?? record.lastExecutedAt
      changes.reconciliationVersion = Math.max(latest.reconciliationVersion ?? 0, version)
    }
    delete changes.id
    const updated = await database.update({
      collection: CURSOR_COLLECTION,
      id,
      changes,
    })
    if (!updated) {
      throw new Error(`Ledger history checkpoint disappeared while ${mode} reconciliation`, { cause: error })
    }
    return updated
  }
}

async function beginHistoryReconciliation({ database, input } = {}) {
  const identity = resolveIdentity(input)
  const updatedAt = validateUpdatedAt(input.updatedAt)
  const id = createCursorId(identity)
  const existing = await database.readOne({
    collection: CURSOR_COLLECTION,
    id,
  })
  const record = createCursorRecord({
    identity,
    lastOrderId: null,
    lastTradeId: null,
    lastExecutedAt: null,
    reconciliationVersion: 0,
    updatedAt,
  })
  return persistReconciliationCursor({
    database,
    record: {
      ...record,
      id,
    },
    existing,
    mode: "starting",
  })
}

async function markHistoryReconciled({ database, input } = {}) {
  const identity = resolveIdentity(input)
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new TypeError("Ledger history reconciliation version must be a positive safe integer")
  }
  const updatedAt = validateUpdatedAt(input.updatedAt)
  const id = createCursorId(identity)
  const existing = await database.readOne({
    collection: CURSOR_COLLECTION,
    id,
  })
  const record = createCursorRecord({
    identity,
    lastOrderId: existing?.lastOrderId ?? null,
    lastTradeId: existing?.lastTradeId ?? null,
    lastExecutedAt: existing?.lastExecutedAt ?? null,
    reconciliationVersion: Math.max(existing?.reconciliationVersion ?? 0, input.version),
    updatedAt,
  })
  return persistReconciliationCursor({
    database,
    record: {
      ...record,
      id,
    },
    existing,
    mode: "completing",
    version: input.version,
  })
}

export function createHistoryCursorRepository({ database } = {}) {
  return Object.freeze({
    get: (input) => getCursor({
      database,
      input,
    }),
    saveOrderCursor: (input) => saveCursor({
      database,
      input,
      cursorField: "lastOrderId",
    }),
    saveTradeCursor: (input) => saveCursor({
      database,
      input,
      cursorField: "lastTradeId",
    }),
    beginHistoryReconciliation: (input) => beginHistoryReconciliation({
      database,
      input,
    }),
    markHistoryReconciled: (input) => markHistoryReconciled({
      database,
      input,
    }),
  })
}
