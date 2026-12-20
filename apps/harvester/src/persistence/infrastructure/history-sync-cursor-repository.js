const HISTORY_SYNC_CURSOR_COLUMNS = Object.freeze({
  order: "last_order_id",
  trade: "last_trade_id",
  reconciliation: "reconciliation_version",
})

function requireString({ value, field }) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(`History-sync cursor ${field} must be a non-empty string`)
  }
  return value
}

function requireCursor({ value, field }) {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError(`History-sync cursor ${field} numeric values must be safe non-negative integers; use a decimal string for large identifiers`)
  }
  const cursor = requireString({
    value: String(value),
    field,
  })
  if (!/^\\d+$/.test(cursor)) {
    throw new TypeError(`History-sync cursor ${field} must contain only decimal digits`)
  }
  return cursor.replace(/^0+(?=\\d)/, "")
}
function requireUpdatedAt(updatedAt) {
  const timestamp = requireString({
    value: updatedAt,
    field: "updatedAt",
  })
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== timestamp) {
    throw new TypeError("History-sync cursor updatedAt must be canonical UTC ISO-8601")
  }
  return timestamp
}

function resolveCursorIdentity({ providerIdentity, environment, symbol }) {
  const providerType = requireString({
    value: providerIdentity?.providerType,
    field: "providerType",
  })
  const providerInstanceId = requireString({
    value: providerIdentity?.providerInstanceId,
    field: "providerInstanceId",
  })
  const accountId = requireString({
    value: providerIdentity?.accountId,
    field: "accountId",
  })
  const tradingEnvironment = requireString({
    value: environment,
    field: "environment",
  })
  if (!["testnet", "live"].includes(tradingEnvironment)) {
    throw new TypeError("History-sync cursor environment must be testnet or live")
  }
  const marketSymbol = requireString({
    value: symbol,
    field: "symbol",
  })
  return {
    id: JSON.stringify([
      tradingEnvironment,
      providerInstanceId,
      providerType,
      accountId,
      marketSymbol,
    ]),
    providerType,
    providerInstanceId,
    accountId,
    environment: tradingEnvironment,
    symbol: marketSymbol,
  }
}

function readCursor({ database, identity }) {
  const row = database.prepare(`
    SELECT
      ${HISTORY_SYNC_CURSOR_COLUMNS.order},
      ${HISTORY_SYNC_CURSOR_COLUMNS.trade},
      ${HISTORY_SYNC_CURSOR_COLUMNS.reconciliation}
    FROM history_sync_cursors
    WHERE id = ?
  `).get(identity.id)
  return {
    lastOrderId: row?.[HISTORY_SYNC_CURSOR_COLUMNS.order] ?? null,
    lastTradeId: row?.[HISTORY_SYNC_CURSOR_COLUMNS.trade] ?? null,
    reconciliationVersion: row?.[HISTORY_SYNC_CURSOR_COLUMNS.reconciliation] ?? 0,
  }
}

function saveCursor({
  database,
  identity,
  cursorType,
  cursorValue,
  updatedAt,
}) {
  const cursorColumn = HISTORY_SYNC_CURSOR_COLUMNS[cursorType]
  if (!cursorColumn) {
    throw new TypeError("History-sync cursor type is not supported")
  }
  const value = requireCursor({
    value: cursorValue,
    field: cursorType,
  })
  const timestamp = requireUpdatedAt(updatedAt)
  const insert = database.prepare(`
    INSERT INTO history_sync_cursors (
      id, provider_type, provider_instance_id, account_id, environment,
      symbol, ${HISTORY_SYNC_CURSOR_COLUMNS.order}, ${HISTORY_SYNC_CURSOR_COLUMNS.trade}, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      ${cursorColumn} = CASE
        WHEN ${cursorColumn} IS NULL OR
          length(excluded.${cursorColumn}) > length(${cursorColumn}) OR
          (
            length(excluded.${cursorColumn}) = length(${cursorColumn}) AND
            excluded.${cursorColumn} > ${cursorColumn}
          )
        THEN excluded.${cursorColumn}
        ELSE ${cursorColumn}
      END,
      updated_at = excluded.updated_at
  `)
  insert.run(
    identity.id,
    identity.providerType,
    identity.providerInstanceId,
    identity.accountId,
    identity.environment,
    identity.symbol,
    cursorColumn === HISTORY_SYNC_CURSOR_COLUMNS.order ? value : null,
    cursorColumn === HISTORY_SYNC_CURSOR_COLUMNS.trade ? value : null,
    timestamp,
  )
}

function saveReconciliationVersion({
  database,
  identity,
  version,
  updatedAt,
  reset = false,
}) {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new TypeError("History-sync reconciliation version must be a non-negative safe integer")
  }
  const timestamp = requireUpdatedAt(updatedAt)
  const updateVersion = reset
    ? "excluded.reconciliation_version"
    : "MAX(history_sync_cursors.reconciliation_version, excluded.reconciliation_version)"
  database.prepare(`
    INSERT INTO history_sync_cursors (
      id, provider_type, provider_instance_id, account_id, environment,
      symbol, updated_at, reconciliation_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      reconciliation_version = ${updateVersion},
      updated_at = excluded.updated_at
  `).run(
    identity.id,
    identity.providerType,
    identity.providerInstanceId,
    identity.accountId,
    identity.environment,
    identity.symbol,
    timestamp,
    version,
  )
}

function createGetCursor({ database }) {
  return async ({ providerIdentity, environment, symbol } = {}) => {
    const identity = resolveCursorIdentity({
      providerIdentity,
      environment,
      symbol,
    })
    return readCursor({
      database,
      identity,
    })
  }
}

function createSaveCursorMethod({ database, cursorType }) {
  return async ({ providerIdentity, environment, symbol, updatedAt, ...values } = {}) => {
    const identity = resolveCursorIdentity({
      providerIdentity,
      environment,
      symbol,
    })
    saveCursor({
      database,
      identity,
      cursorType,
      cursorValue: values[cursorType === "order" ? "lastOrderId" : "lastTradeId"],
      updatedAt,
    })
  }
}

function createBeginHistoryReconciliation({ database }) {
  return async ({ providerIdentity, environment, symbol, updatedAt } = {}) => {
    const identity = resolveCursorIdentity({
      providerIdentity,
      environment,
      symbol,
    })
    saveReconciliationVersion({
      database,
      identity,
      version: 0,
      updatedAt,
      reset: true,
    })
  }
}

function createMarkHistoryReconciled({ database }) {
  return async ({ providerIdentity, environment, symbol, version, updatedAt } = {}) => {
    const identity = resolveCursorIdentity({
      providerIdentity,
      environment,
      symbol,
    })
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new TypeError("History-sync reconciliation completion requires a positive version")
    }
    saveReconciliationVersion({
      database,
      identity,
      version,
      updatedAt,
    })
  }
}

export function createHistorySyncCursorRepository({ database } = {}) {
  if (!database || typeof database.prepare !== "function") {
    throw new TypeError("History-sync cursor persistence requires a connected SQLite database")
  }
  return Object.freeze({
    get: createGetCursor({ database }),
    saveOrderCursor: createSaveCursorMethod({
      database,
      cursorType: "order",
    }),
    saveTradeCursor: createSaveCursorMethod({
      database,
      cursorType: "trade",
    }),
    beginHistoryReconciliation: createBeginHistoryReconciliation({ database }),
    markHistoryReconciled: createMarkHistoryReconciled({ database }),
  })
}
