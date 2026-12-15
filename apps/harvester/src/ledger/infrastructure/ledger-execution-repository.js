import { createHash } from "node:crypto"
import { DatabaseConflictError } from "@coinzilla/db"

const EXECUTIONS = "ledger_executions"
const STATUSES = "ledger_sync_status"

function assertString({ value, field } = {}) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(["Ledger execution ", field, " must be a non-empty string"].join(""))
  }
  return value
}

function scopeFrom({ environment, providerIdentity }) {
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("Ledger execution environment must be testnet or live")
  }
  return {
    environment,
    providerIdentity: {
      providerType: assertString({
      value: providerIdentity?.providerType,
      field: "providerType",
    }),
      providerInstanceId: assertString({
      value: providerIdentity?.providerInstanceId,
      field: "providerInstanceId",
    }),
      accountId: assertString({
      value: providerIdentity?.accountId,
      field: "accountId",
    }),
    },
  }
}

function recordId({ scope, prefix, identity = [] }) {
  const key = JSON.stringify([
    scope.environment,
    scope.providerIdentity.providerType,
    scope.providerIdentity.providerInstanceId,
    scope.providerIdentity.accountId,
    ...identity,
  ])
  return createHash("sha256").update([prefix, key].join(":")).digest("hex")
}

function mapAsset(asset) {
  return {
    id: assertString({
      value: asset?.id,
      field: "asset.id",
    }),
    code: assertString({
      value: asset?.code,
      field: "asset.code",
    }),
  }
}

function mapMoney(money) {
  if (typeof money?.amount !== "string") {
    throw new TypeError("Ledger execution amounts must be exact decimal strings")
  }
  return {
    amount: money.amount,
    asset: mapAsset(money.asset),
  }
}

function mapMarket(market) {
  return {
    id: assertString({
      value: market?.id,
      field: "market.id",
    }),
    venue: assertString({
      value: market?.venue,
      field: "market.venue",
    }),
    symbol: assertString({
      value: market?.symbol,
      field: "market.symbol",
    }),
    baseAsset: mapAsset(market?.baseAsset),
    quoteAsset: mapAsset(market?.quoteAsset),
  }
}

function mapCommission(commission) {
  return {
    amount: mapMoney(commission?.amount),
    quoteValue: commission?.quoteValue ? mapMoney(commission.quoteValue) : null,
  }
}

function createExecutionRecord({ fill, environment }) {
  const scope = scopeFrom({
    environment,
    providerIdentity: fill,
  })
  const market = mapMarket(fill.market)
  const tradeId = assertString({
      value: fill.tradeId,
      field: "tradeId",
    })
  const side = assertString({
      value: fill.side,
      field: "side",
    })
  if (!["BUY", "SELL"].includes(side)) {
    throw new TypeError("Ledger execution side must be BUY or SELL")
  }
  if (!Number.isSafeInteger(fill.executedAt) || fill.executedAt < 0) {
    throw new TypeError("Ledger execution timestamp must be a non-negative safe integer")
  }
  if (!Array.isArray(fill.commissions)) {
    throw new TypeError("Ledger execution commissions must be an array")
  }
  return {
    id: recordId({
      scope,
      prefix: "execution",
      identity: [market.id, tradeId],
    }),
    environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    marketId: market.id,
    market,
    symbol: market.symbol,
    tradeId,
    brokerOrderId: fill.brokerOrderId ?? null,
    clientOrderId: fill.clientOrderId ?? null,
    side,
    price: mapMoney(fill.price),
    quantity: mapMoney(fill.quantity),
    quoteQuantity: mapMoney(fill.quoteQuantity),
    liquidityRole: fill.liquidityRole ?? null,
    commissionStatus: assertString({
      value: fill.commissionStatus,
      field: "commissionStatus",
    }),
    executedAt: fill.executedAt,
    commissions: fill.commissions.map(mapCommission),
  }
}

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return ["[", value.map(stableSerialize).join(","), "]"].join("")
  }
  if (value !== null && typeof value === "object") {
    return ["{", Object.keys(value).sort().map((key) =>
      [JSON.stringify(key), ":", stableSerialize(value[key])].join("")).join(","), "}"].join("")
  }
  return JSON.stringify(value)
}

function createConflictError(record) {
  const error = new Error("Persisted Ledger execution conflicts with immutable broker execution facts")
  error.name = "LedgerExecutionIdentityConflictError"
  error.code = "HARVESTER_LEDGER_EXECUTION_IDENTITY_CONFLICT"
  error.context = {
    environment: record.environment,
    providerType: record.providerType,
    providerInstanceId: record.providerInstanceId,
    accountId: record.accountId,
    marketId: record.marketId,
    tradeId: record.tradeId,
  }
  return error
}

async function upsertExecution({ database, fill, environment }) {
  const record = createExecutionRecord({
    fill,
    environment,
  })
  try {
    const created = await database.create({
      collection: EXECUTIONS,
      record,
    })
    return {
      inserted: true,
      record: created,
    }
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    const existing = await database.readOne({
      collection: EXECUTIONS,
      id: record.id,
    })
    if (!existing || stableSerialize(existing) !== stableSerialize(record)) {
      throw createConflictError(record)
    }
    return {
      inserted: false,
      record: existing,
    }
  }
}

function executionFilter({ scope, marketId } = {}) {
  const filter = {
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
  }
  if (marketId !== undefined) {
    filter.marketId = assertString({
      value: marketId,
      field: "marketId",
    })
  }
  return filter
}

async function listExecutions({ database, scope, marketId, direction = "desc", limit = 1000, offset = 0 }) {
  const normalizedScope = scopeFrom(scope)
  if (!["asc", "desc"].includes(direction)
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000
    || !Number.isSafeInteger(offset) || offset < 0) {
    throw new TypeError("Ledger execution pagination is invalid")
  }
  return database.readMany({
    collection: EXECUTIONS,
    query: {
      filter: executionFilter({
        scope: normalizedScope,
        marketId,
      }),
      sort: [{
        field: "executedAt",
        direction,
      }, {
        field: "id",
        direction,
      }],
      limit,
      offset,
    },
  })
}

function createStatusRecord({ scope, status }) {
  if (typeof status?.status !== "string" || typeof status.runId !== "string") {
    throw new TypeError("Ledger sync status must contain status and runId")
  }
  return {
    id: recordId({
      scope,
      prefix: "sync-status",
    }),
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    status,
  }
}

async function updateStatus({ database, record }) {
  return database.update({
    collection: STATUSES,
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

async function saveSyncStatus({ database, scope, status }) {
  const record = createStatusRecord({
    scope: scopeFrom(scope),
    status,
  })
  const existing = await database.readOne({
    collection: STATUSES,
    id: record.id,
  })
  if (existing) {
    return updateStatus({
      database,
      record,
    })
  }
  try {
    return await database.create({
      collection: STATUSES,
      record,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    return updateStatus({
      database,
      record,
    })
  }
}

async function getSyncStatus({ database, scope }) {
  const normalizedScope = scopeFrom(scope)
  const record = await database.readOne({
    collection: STATUSES,
    id: recordId({
      scope: normalizedScope,
      prefix: "sync-status",
    }),
  })
  return record?.status ?? null
}

export function createLedgerExecutionRepository({ database } = {}) {
  for (const method of ["create", "readOne", "readMany", "update"]) {
    if (typeof database?.[method] !== "function") {
      throw new TypeError("Ledger execution repository requires provider-neutral database CRUD")
    }
  }
  return Object.freeze({
    upsertExecution: (input) => upsertExecution({
      database,
      ...input,
    }),
    listExecutions: (input) => listExecutions({
      database,
      ...input,
    }),
    saveSyncStatus: (input) => saveSyncStatus({
      database,
      ...input,
    }),
    getSyncStatus: (input) => getSyncStatus({
      database,
      ...input,
    }),
  })
}
