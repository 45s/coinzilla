import { createHash } from "node:crypto"
import { DatabaseConflictError } from "@coinzilla/db"
import { applyMarketLedgerFills } from "../domain/calculate-market-ledger.js"

const POSITION_COLLECTION = "ledger_positions"
const REBUILD_COLLECTION = "ledger_position_rebuilds"
const DEFAULT_COVERAGE_REASON = "Broker history retention boundary is not verifiable."

function assertString({ value, field } = {}) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new TypeError(`Ledger position ${field} must be a non-empty string`)
  }
  return value
}

function resolveScope({ scope } = {}) {
  const environment = assertString({
    value: scope?.environment,
    field: "environment",
  })
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("Ledger position environment must be testnet or live")
  }
  return {
    environment,
    providerType: assertString({
      value: scope?.providerIdentity?.providerType,
      field: "providerType",
    }),
    providerInstanceId: assertString({
      value: scope?.providerIdentity?.providerInstanceId,
      field: "providerInstanceId",
    }),
    accountId: assertString({
      value: scope?.providerIdentity?.accountId,
      field: "accountId",
    }),
  }
}

function createRecordId({ scope, identity, prefix } = {}) {
  const key = JSON.stringify([
    scope.environment,
    scope.providerType,
    scope.providerInstanceId,
    scope.accountId,
    identity,
  ])
  return createHash("sha256").update(`${prefix}:${key}`).digest("hex")
}

function createPositionId({ scope, marketId } = {}) {
  return createRecordId({
    scope,
    identity: marketId,
    prefix: "ledger-position",
  })
}

function createRebuildId({ scope, symbol } = {}) {
  return createRecordId({
    scope,
    identity: symbol,
    prefix: "ledger-position-rebuild",
  })
}

function mapAsset({ asset, field } = {}) {
  return {
    id: assertString({
      value: asset?.id,
      field: `${field}.id`,
    }),
    code: assertString({
      value: asset?.code,
      field: `${field}.code`,
    }),
  }
}

function mapMarket({ market } = {}) {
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
    baseAsset: mapAsset({
      asset: market?.baseAsset,
      field: "market.baseAsset",
    }),
    quoteAsset: mapAsset({
      asset: market?.quoteAsset,
      field: "market.quoteAsset",
    }),
  }
}

function normalizeCursor({ value, field } = {}) {
  const cursor = assertString({
    value: String(value),
    field,
  })
  if (!/^\d+$/.test(cursor)) {
    throw new TypeError(`Ledger position ${field} must contain decimal digits`)
  }
  return cursor
}

function validateUpdatedAt({ value } = {}) {
  const timestamp = assertString({
    value,
    field: "updatedAt",
  })
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== timestamp) {
    throw new TypeError("Ledger position updatedAt must be canonical UTC ISO-8601")
  }
  return timestamp
}

function createDefaultCoverage() {
  return Object.freeze({
    status: "available_history_only",
    complete: false,
    retentionVerified: false,
    reason: DEFAULT_COVERAGE_REASON,
  })
}

function normalizeCoverage({ coverage } = {}) {
  const retentionVerified = coverage?.retentionVerified === true
  const complete = retentionVerified && coverage?.complete === true
  return Object.freeze({
    status: complete ? "complete" : "available_history_only",
    complete,
    retentionVerified,
    reason: typeof coverage?.reason === "string" && coverage.reason.trim()
      ? coverage.reason
      : DEFAULT_COVERAGE_REASON,
  })
}

function validateCanonicalFill({ fill, scope, market, previousTradeId } = {}) {
  const tradeId = normalizeCursor({
    value: fill.tradeId,
    field: "fill.tradeId",
  })
  const orderId = normalizeCursor({
    value: fill.brokerOrderId,
    field: "fill.brokerOrderId",
  })
  if (previousTradeId !== null && BigInt(tradeId) <= BigInt(previousTradeId)) {
    throw new TypeError("Ledger position fill page trade IDs must be strictly increasing")
  }
  const matchesScope = fill.market?.id === market.id
    && fill.environment === scope.environment
    && fill.providerType === scope.providerType
    && fill.providerInstanceId === scope.providerInstanceId
    && fill.accountId === scope.accountId
    && Number.isSafeInteger(fill.executedAt)
    && fill.executedAt >= 0
  if (!matchesScope) {
    throw new TypeError("Ledger position fill page contains a mismatched market, account or execution timestamp")
  }
  return {
    tradeId,
    orderId,
  }
}

function validateFillPage({ input, scope, market } = {}) {
  if (!Array.isArray(input.fills) || input.fills.length === 0) {
    throw new TypeError("Ledger position fill page must contain canonical fills")
  }
  const lastTradeId = normalizeCursor({
    value: input.lastTradeId,
    field: "lastTradeId",
  })
  let previousTradeId = null
  let lastOrderId = null
  for (const fill of input.fills) {
    const identity = validateCanonicalFill({
      fill,
      scope,
      market,
      previousTradeId,
    })
    lastOrderId = chooseMaximumCursor({
      current: lastOrderId,
      incoming: identity.orderId,
    })
    previousTradeId = identity.tradeId
  }
  if (previousTradeId !== lastTradeId) {
    throw new TypeError("Ledger position page cursor must match its last canonical fill")
  }
  const lastFill = input.fills.at(-1)
  const lastExecutedAt = input.lastExecutedAt ?? lastFill.executedAt
  if (lastExecutedAt !== lastFill.executedAt) {
    throw new TypeError("Ledger position execution timestamp cursor must match its last canonical fill")
  }
  return {
    lastOrderId,
    lastTradeId,
    lastExecutedAt,
    updatedAt: validateUpdatedAt({
      value: input.updatedAt,
    }),
  }
}

function chooseMaximumCursor({ current, incoming } = {}) {
  if (current === null || current === undefined) {
    return incoming
  }
  if (incoming === null || incoming === undefined) {
    return current
  }
  return BigInt(current) > BigInt(incoming) ? current : incoming
}

function createPositionRecord({ id, scope, market, summary, existing, page } = {}) {
  return {
    id,
    ...scope,
    market,
    marketId: market.id,
    symbol: market.symbol,
    summary,
    lastOrderId: chooseMaximumCursor({
      current: existing?.lastOrderId,
      incoming: page.lastOrderId,
    }),
    lastTradeId: chooseMaximumCursor({
      current: existing?.lastTradeId,
      incoming: page.lastTradeId,
    }),
    lastExecutedAt: page.lastExecutedAt ?? existing?.lastExecutedAt ?? null,
    coverage: existing?.coverage ?? createDefaultCoverage(),
    projectionVersion: 1,
    updatedAt: page.updatedAt,
  }
}

async function persistPositionRecord({ database, collection, record, existing, retryInput } = {}) {
  if (existing) {
    const changes = { ...record }
    delete changes.id
    const updated = await database.update({
      collection,
      id: record.id,
      changes,
    })
    if (!updated) {
      throw new Error("Ledger compact position disappeared during update")
    }
    return updated
  }
  try {
    return await database.create({
      collection,
      record,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    const concurrent = await database.readOne({
      collection,
      id: record.id,
    })
    if (!concurrent) {
      throw error
    }
    if (retryInput) {
      return applyFillPageToRecord({
        database,
        collection,
        id: record.id,
        existing: concurrent,
        ...retryInput,
      })
    }
    const changes = { ...record }
    delete changes.id
    const updated = await database.update({
      collection,
      id: record.id,
      changes,
    })
    if (!updated) {
      throw new Error("Ledger compact position disappeared during concurrent rebuild promotion", { cause: error })
    }
    return updated
  }
}

async function applyFillPageToRecord({ database, collection, id, existing, input, scope, market, page } = {}) {
  const previousTradeId = existing?.lastTradeId ?? null
  const newFills = input.fills.filter((fill) =>
    previousTradeId === null || BigInt(fill.tradeId) > BigInt(previousTradeId))
  if (newFills.length === 0) {
    return {
      applied: false,
      summary: existing?.summary ?? null,
      record: existing ?? null,
    }
  }
  const summary = applyMarketLedgerFills({
    market,
    previousSummary: existing?.summary ?? null,
    fills: newFills,
  })
  const nextPage = {
    ...page,
    lastTradeId: newFills.at(-1).tradeId,
    lastExecutedAt: newFills.at(-1).executedAt,
  }
  const record = createPositionRecord({
    id,
    scope,
    market,
    summary,
    existing,
    page: nextPage,
  })
  const stored = await persistPositionRecord({
    database,
    collection,
    record,
    existing,
    retryInput: {
      input,
      scope,
      market,
      page,
    },
  })
  return {
    applied: true,
    summary: stored.summary,
    record: stored,
  }
}

async function applyFillPage({ database, input } = {}) {
  const scope = resolveScope({
    scope: input.scope,
  })
  const market = mapMarket({
    market: input.market,
  })
  const page = validateFillPage({
    input,
    scope,
    market,
  })
  const rebuildId = createRebuildId({
    scope,
    symbol: market.symbol,
  })
  const rebuild = await database.readOne({
    collection: REBUILD_COLLECTION,
    id: rebuildId,
  })
  const collection = rebuild ? REBUILD_COLLECTION : POSITION_COLLECTION
  const id = rebuild
    ? rebuildId
    : createPositionId({
      scope,
      marketId: market.id,
    })
  const existing = rebuild ?? await database.readOne({
    collection,
    id,
  })
  return applyFillPageToRecord({
    database,
    collection,
    id,
    existing,
    input,
    scope,
    market,
    page,
  })
}

function createRebuildRecord({ id, scope, symbol, input, existing } = {}) {
  return {
    id,
    ...scope,
    symbol,
    market: existing?.market ?? null,
    marketId: existing?.marketId ?? null,
    summary: existing?.summary ?? null,
    lastOrderId: existing?.lastOrderId ?? null,
    lastTradeId: existing?.lastTradeId ?? null,
    lastExecutedAt: existing?.lastExecutedAt ?? null,
    coverage: {
      status: "rebuilding",
      complete: false,
      retentionVerified: false,
      reason: DEFAULT_COVERAGE_REASON,
    },
    projectionVersion: 1,
    updatedAt: validateUpdatedAt({
      value: input.updatedAt,
    }),
  }
}

async function persistRebuildRecord({ database, id, record, existing } = {}) {
  if (existing) {
    const changes = { ...record }
    delete changes.id
    const reset = await database.update({
      collection: REBUILD_COLLECTION,
      id,
      changes,
    })
    if (!reset) {
      throw new Error("Ledger position rebuild staging record could not be reset")
    }
    return reset
  }
  try {
    return await database.create({
      collection: REBUILD_COLLECTION,
      record,
    })
  } catch (error) {
    if (!(error instanceof DatabaseConflictError) && error?.code !== "DB_RECORD_CONFLICT") {
      throw error
    }
    const concurrent = await database.readOne({
      collection: REBUILD_COLLECTION,
      id,
    })
    if (!concurrent) {
      throw error
    }
    return concurrent
  }
}

function validatePreservedPosition({ preservedPosition, scope, symbol } = {}) {
  if (!preservedPosition) {
    return
  }
  const expectedIdentity = {
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
    symbol,
  }
  for (const [field, expected] of Object.entries(expectedIdentity)) {
    if (preservedPosition[field] !== expected) {
      throw new TypeError("Ledger rebuild preserved position does not match its account and market scope")
    }
  }
  if (preservedPosition.marketId !== preservedPosition.market?.id
    || preservedPosition.market?.symbol !== symbol) {
    throw new TypeError("Ledger rebuild preserved position market identity is invalid")
  }
}

async function persistPreservedPosition({ database, scope, symbol, existing, preservedPosition } = {}) {
  if (existing || !preservedPosition) {
    return existing
  }
  const preservedId = createPositionId({
    scope,
    marketId: preservedPosition.marketId,
  })
  await persistPositionRecord({
    database,
    collection: POSITION_COLLECTION,
    record: {
      ...preservedPosition,
      id: preservedId,
    },
    existing: null,
  })
  return database.readOne({
    collection: POSITION_COLLECTION,
    id: preservedId,
  })
}

async function beginRebuild({ database, input } = {}) {
  const scope = resolveScope({ scope: input.scope })
  const symbol = assertString({
    value: input.symbol,
    field: "symbol",
  })
  const id = createRebuildId({
    scope,
    symbol,
  })
  const activePositions = await database.readMany({
    collection: POSITION_COLLECTION,
    query: {
      filter: {
        ...scope,
        symbol,
      },
    },
  })
  if (activePositions.length > 1) {
    throw new Error("Ledger compact position scope contains more than one active market summary")
  }
  const existing = activePositions[0] ?? null
  const preservedPosition = input.preservedPosition ?? null
  validatePreservedPosition({
    preservedPosition,
    scope,
    symbol,
  })
  const seedPosition = await persistPreservedPosition({
    database,
    scope,
    symbol,
    existing,
    preservedPosition,
  })
  const record = createRebuildRecord({
    id,
    scope,
    symbol,
    input,
    existing: preservedPosition ?? seedPosition,
  })
  const existingRebuild = await database.readOne({
    collection: REBUILD_COLLECTION,
    id,
  })
  return persistRebuildRecord({
    database,
    id,
    record,
    existing: existingRebuild,
  })
}

async function updateActiveCoverage({ database, scope, symbol, input } = {}) {
  const activeRecords = await database.readMany({
    collection: POSITION_COLLECTION,
    query: {
      filter: {
        ...scope,
        symbol,
      },
    },
  })
  const coverage = normalizeCoverage({
    coverage: input.coverage,
  })
  const updatedAt = validateUpdatedAt({
    value: input.updatedAt,
  })
  for (const active of activeRecords) {
    await database.update({
      collection: POSITION_COLLECTION,
      id: active.id,
      changes: {
        coverage,
        updatedAt,
      },
    })
  }
}

function createPromotedPositionRecord({ stage, scope, input } = {}) {
  return {
    ...stage,
    id: createPositionId({
      scope,
      marketId: stage.marketId,
    }),
    coverage: normalizeCoverage({
      coverage: input.coverage,
    }),
    updatedAt: validateUpdatedAt({
      value: input.updatedAt,
    }),
  }
}

async function promoteRebuild({ database, stage, record } = {}) {
  const active = await database.readOne({
    collection: POSITION_COLLECTION,
    id: record.id,
  })
  await persistPositionRecord({
    database,
    collection: POSITION_COLLECTION,
    record,
    existing: active,
  })
  const deleted = await database.delete({
    collection: REBUILD_COLLECTION,
    id: stage.id,
  })
  if (deleted !== true) {
    throw new Error("Completed Ledger position rebuild staging record could not be removed")
  }
}

async function completeRebuild({ database, input } = {}) {
  const scope = resolveScope({ scope: input.scope })
  const symbol = assertString({ value: input.symbol,
field: "symbol" })
  const id = createRebuildId({ scope,
symbol })
  const stage = await database.readOne({ collection: REBUILD_COLLECTION,
id })
  if (!stage) {
    return { promoted: false,
reason: "no_rebuild" }
  }
  if (!stage.summary || !stage.market) {
    await database.delete({ collection: REBUILD_COLLECTION,
id })
    await updateActiveCoverage({ database,
scope,
symbol,
input })
    return { promoted: false,
reason: "no_reconciled_fills" }
  }
  const record = createPromotedPositionRecord({ stage,
scope,
input })
  await promoteRebuild({ database,
stage,
record })
  return { promoted: true,
summary: record.summary }
}

async function getPosition({ database, input } = {}) {
  const scope = resolveScope({
    scope: input.scope,
  })
  const marketId = assertString({
    value: input.marketId,
    field: "marketId",
  })
  const record = await database.readOne({
    collection: POSITION_COLLECTION,
    id: createPositionId({
      scope,
      marketId,
    }),
  })
  return record?.summary ?? null
}

async function listPositions({ database, input } = {}) {
  const scope = resolveScope({
    scope: input.scope,
  })
  return database.readMany({
    collection: POSITION_COLLECTION,
    query: {
      filter: scope,
      sort: [{
        field: "symbol",
        direction: "asc",
      }],
    },
  })
}

export function createLedgerPositionRepository({ database } = {}) {
  for (const method of ["create", "readOne", "readMany", "update", "delete"]) {
    if (typeof database?.[method] !== "function") {
      throw new TypeError("Ledger position repository requires provider-neutral database CRUD")
    }
  }
  return Object.freeze({
    applyFillPage: (input) => applyFillPage({
      database,
      input,
    }),
    beginRebuild: (input) => beginRebuild({
      database,
      input,
    }),
    completeRebuild: (input) => completeRebuild({
      database,
      input,
    }),
    getPosition: (input) => getPosition({
      database,
      input,
    }),
    listPositions: (input) => listPositions({
      database,
      input,
    }),
  })
}
