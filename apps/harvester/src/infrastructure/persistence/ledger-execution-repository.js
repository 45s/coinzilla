import { createHash } from "node:crypto"
import { DatabaseConflictError } from "@coinzilla/db"

const EXECUTION_COLLECTION = "ledger_executions"
const SYNC_STATUS_COLLECTION = "ledger_sync_status"
const VALID_ENVIRONMENTS = new Set(["testnet", "live"])

function requireString({ value, field } = {}) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(["Ledger execution ", field, " must be a non-empty string"].join(""))
  }
  return value
}

function resolveScope({ environment, providerIdentity } = {}) {
  if (!VALID_ENVIRONMENTS.has(environment)) {
    throw new TypeError("Ledger execution environment must be testnet or live")
  }
  const identity = {}
  for (const field of ["providerType", "providerInstanceId", "accountId"]) {
    identity[field] = requireString({
      value: providerIdentity?.[field],
      field,
    })
  }
  return Object.freeze({
    environment,
    providerIdentity: Object.freeze(identity),
  })
}

function createScopedRecordId({ prefix, scope, identity = [] } = {}) {
  const key = JSON.stringify([
    scope.environment,
    scope.providerIdentity.providerType,
    scope.providerIdentity.providerInstanceId,
    scope.providerIdentity.accountId,
    ...identity,
  ])
  return createHash("sha256").update(prefix + ":" + key).digest("hex")
}

function mapAsset(asset) {
  return {
    id: requireString({
      value: asset?.id,
      field: "asset.id",
    }),
    code: requireString({
      value: asset?.code,
      field: "asset.code",
    }),
  }
}

function mapMoney({ money, field } = {}) {
  if (typeof money?.amount !== "string") {
    throw new TypeError("Ledger execution monetary values must be exact decimal strings")
  }
  return {
    amount: money.amount,
    asset: mapAsset(money.asset),
  }
}

function createMarketRecord({ market } = {}) {
  return Object.freeze({
    id: requireString({
      value: market?.id,
      field: "market.id",
    }),
    venue: requireString({
      value: market?.venue,
      field: "market.venue",
    }),
    symbol: requireString({
      value: market?.symbol,
      field: "market.symbol",
    }),
    baseAsset: Object.freeze(mapAsset(market?.baseAsset)),
    quoteAsset: Object.freeze(mapAsset(market?.quoteAsset)),
  })
}

function mapCommission(commission) {
  return {
    amount: mapMoney({
      money: commission?.amount,
      field: "commission.amount",
    }),
    quoteValue: commission?.quoteValue
      ? mapMoney({
        money: commission.quoteValue,
        field: "commission.quoteValue",
      })
      : null,
  }
}

function createExecutionRecord({ fill, environment } = {}) {
  const scope = resolveScope({
    environment,
    providerIdentity: fill,
  })
  const market = createMarketRecord({
    market: fill.market,
  })
  const tradeId = requireString({
    value: fill.tradeId,
    field: "tradeId",
  })
  if (!Number.isSafeInteger(fill.executedAt) || fill.executedAt < 0) {
    throw new TypeError("Ledger execution timestamp must be a non-negative safe integer")
  }
  if (!Array.isArray(fill.commissions)) {
    throw new TypeError("Ledger execution commissions must be an array")
  }
  return Object.freeze({
    id: createScopedRecordId({
      prefix: "execution",
      scope,
      identity: [market.id, tradeId],
    }),
    environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    marketId: market.id,
    market,
    tradeId,
    brokerOrderId: fill.brokerOrderId ?? null,
    clientOrderId: fill.clientOrderId ?? null,
    side: requireString({
      value: fill.side,
      field: "side",
    }),
    price: mapMoney({
      money: fill.price,
      field: "price",
    }),
    quantity: mapMoney({
      money: fill.quantity,
      field: "quantity",
    }),
    quoteQuantity: mapMoney({
      money: fill.quoteQuantity,
      field: "quoteQuantity",
    }),
    liquidityRole: fill.liquidityRole ?? null,
    commissionStatus: requireString({
      value: fill.commissionStatus,
      field: "commissionStatus",
    }),
    executedAt: fill.executedAt,
    commissions: Object.freeze(fill.commissions.map(mapCommission)),
  })
}

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return "[" + value.map(stableSerialize).join(",") + "]"
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableSerialize(value[key]))
    return "{" + entries.join(",") + "}"
  }
  return JSON.stringify(value)
}

function createExecutionConflictError({ record } = {}) {
  const error = new Error("Persisted Ledger execution conflicts with immutable broker execution facts")
  error.name = "LedgerExecutionIdentityConflictError"
  error.code = "HARVESTER_LEDGER_EXECUTION_IDENTITY_CONFLICT"
  error.context = Object.freeze({
    environment: record.environment,
    providerType: record.providerType,
    providerInstanceId: record.providerInstanceId,
    accountId: record.accountId,
    marketId: record.marketId,
    tradeId: record.tradeId,
  })
  return error
}

async function resolveDuplicateExecution({ database, record } = {}) {
  const existing = await database.readOne({
    collection: EXECUTION_COLLECTION,
    id: record.id,
  })
  if (!existing || stableSerialize(existing) !== stableSerialize(record)) {
    throw createExecutionConflictError({ record })
  }
  return Object.freeze({
    inserted: false,
    record: existing,
  })
}

async function upsertExecution({ database, fill, environment } = {}) {
  const record = createExecutionRecord({
    fill,
    environment,
  })
  try {
    const created = await database.create({
      collection: EXECUTION_COLLECTION,
      record,
    })
    return Object.freeze({
      inserted: true,
      record: created,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    return resolveDuplicateExecution({
      database,
      record,
    })
  }
}

function createExecutionFilter({ scope, marketId } = {}) {
  const filter = {
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
  }
  if (marketId !== undefined) {
    filter.marketId = requireString({
      value: marketId,
      field: "marketId",
    })
  }
  return filter
}

function validateExecutionPage({ direction, limit, offset } = {}) {
  if (!["asc", "desc"].includes(direction)) {
    throw new TypeError("Ledger execution sort direction must be asc or desc")
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) {
    throw new TypeError("Ledger execution limit must be between 1 and 10000")
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new TypeError("Ledger execution offset must be a non-negative safe integer")
  }
}

async function listExecutions({ database, scope, marketId, direction = "desc", limit = 1000, offset = 0 } = {}) {
  validateExecutionPage({
    direction,
    limit,
    offset,
  })
  const normalizedScope = resolveScope(scope)
  return database.readMany({
    collection: EXECUTION_COLLECTION,
    query: {
      filter: createExecutionFilter({
        scope: normalizedScope,
        marketId,
      }),
      sort: [{
        field: "executedAt",
        direction,
      }],
      limit,
      offset,
    },
  })
}

function createSyncStatusRecord({ scope, status } = {}) {
  if (!status || typeof status.status !== "string" || typeof status.runId !== "string") {
    throw new TypeError("Ledger synchronization status must contain status and runId")
  }
  return {
    id: createScopedRecordId({
      prefix: "sync-status",
      scope,
    }),
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    status,
  }
}

async function updateSyncStatus({ database, record } = {}) {
  return database.update({
    collection: SYNC_STATUS_COLLECTION,
    id: record.id,
    changes: {
      environment: record.environment,
      providerType: record.providerType,
      providerInstanceId: record.providerInstanceId,
      accountId: record.accountId,
      status: record.status,
    },
  })
}

async function saveSyncStatus({ database, scope, status } = {}) {
  const normalizedScope = resolveScope(scope)
  const record = createSyncStatusRecord({
    scope: normalizedScope,
    status,
  })
  const existing = await database.readOne({
    collection: SYNC_STATUS_COLLECTION,
    id: record.id,
  })
  if (existing) {
    return updateSyncStatus({
      database,
      record,
    })
  }
  try {
    return await database.create({
      collection: SYNC_STATUS_COLLECTION,
      record,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    return updateSyncStatus({
      database,
      record,
    })
  }
}

async function getSyncStatus({ database, scope } = {}) {
  const normalizedScope = resolveScope(scope)
  const id = createScopedRecordId({
    prefix: "sync-status",
    scope: normalizedScope,
  })
  const record = await database.readOne({
    collection: SYNC_STATUS_COLLECTION,
    id,
  })
  return record?.status ?? null
}

/**
 * Provider-neutral persistence adapter for immutable Ledger executions and sync status.
 *
 * @param {{database: object}} input
 * @returns {object} Ledger execution repository port.
 */
export function createLedgerExecutionRepository({ database } = {}) {
  if (typeof database?.create !== "function"
    || typeof database?.readOne !== "function"
    || typeof database?.readMany !== "function"
    || typeof database?.update !== "function") {
    throw new TypeError("Ledger execution repository requires provider-neutral database CRUD operations")
  }
  return Object.freeze({
    upsertExecution: ({ fill, environment } = {}) => upsertExecution({
      database,
      fill,
      environment,
    }),
    listExecutions: ({ scope, marketId, direction, limit, offset } = {}) => listExecutions({
      database,
      scope,
      marketId,
      direction,
      limit,
      offset,
    }),
    saveSyncStatus: ({ scope, status } = {}) => saveSyncStatus({
      database,
      scope,
      status,
    }),
    getSyncStatus: ({ scope } = {}) => getSyncStatus({
      database,
      scope,
    }),
  })
}
