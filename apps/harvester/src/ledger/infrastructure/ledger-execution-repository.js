import { createHash } from "node:crypto"
import { DatabaseConflictError } from "@coinzilla/db"

const EXECUTIONS = "ledger_executions"
const STATUSES = "ledger_sync_status"

function assertString({ value, field } = {}) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(`Ledger sync-status ${field} must be a non-empty string`)
  }
  return value
}

function scopeFrom({ environment, providerIdentity }) {
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("Ledger sync-status environment must be testnet or live")
  }
  return {
    environment,
    providerIdentity: {
      providerType: assertString({ value: providerIdentity?.providerType,
field: "providerType" }),
      providerInstanceId: assertString({ value: providerIdentity?.providerInstanceId,
field: "providerInstanceId" }),
      accountId: assertString({ value: providerIdentity?.accountId,
field: "accountId" }),
    },
  }
}

function recordId({ scope } = {}) {
  const key = JSON.stringify([
    scope.environment,
    scope.providerIdentity.providerType,
    scope.providerIdentity.providerInstanceId,
    scope.providerIdentity.accountId,
  ])
  return createHash("sha256").update(["sync-status", key].join(":")).digest("hex")
}

/**
 * Read-only access to pre-compaction per-fill records plus durable sync status.
 * The compact synchronization workflow never writes ledger_executions.
 */
async function listLegacyExecutions({ database, scope, marketId, direction = "desc", limit = 1000, offset = 0 }) {
  const normalizedScope = scopeFrom(scope)
  if (!["asc", "desc"].includes(direction)
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000
    || !Number.isSafeInteger(offset) || offset < 0) {
    throw new TypeError("Legacy Ledger execution pagination is invalid")
  }
  const filter = {
    environment: normalizedScope.environment,
    providerType: normalizedScope.providerIdentity.providerType,
    providerInstanceId: normalizedScope.providerIdentity.providerInstanceId,
    accountId: normalizedScope.providerIdentity.accountId,
  }
  if (marketId !== undefined) {
    filter.marketId = assertString({
      value: marketId,
      field: "marketId",
    })
  }
  return database.readMany({
    collection: EXECUTIONS,
    query: {
      filter,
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
    id: recordId({ scope }),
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
    return updateStatus({ database,
record })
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
    return updateStatus({ database,
record })
  }
}

async function getSyncStatus({ database, scope }) {
  const normalizedScope = scopeFrom(scope)
  const record = await database.readOne({
    collection: STATUSES,
    id: recordId({ scope: normalizedScope }),
  })
  return record?.status ?? null
}

export function createLedgerExecutionRepository({ database } = {}) {
  for (const method of ["create", "readOne", "readMany", "update"]) {
    if (typeof database?.[method] !== "function") {
      throw new TypeError("Ledger sync-status repository requires provider-neutral database CRUD")
    }
  }
  return Object.freeze({
    listExecutions: (input) => listLegacyExecutions({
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
