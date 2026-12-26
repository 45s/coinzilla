import {
  Asset,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import {
  defaultLogger,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateMarketLedger } from "../domain/calculate-market-ledger.js"
import { assertLedgerExecutionQueryRepository } from "../application/ports/ledger-execution-query-repository.js"

const EXECUTION_PAGE_SIZE = 10_000
const DEFAULT_HISTORY_LIMIT = 100
const LEDGER_FAILURE_LOG_INTERVAL_MS = 60_000
const MAX_RETAINED_LEDGER_FAILURES = 1_000

export function describeLedgerQueryErrorChain(error) {
  const pending = [error]
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    const name = typeof current.name === "string" &&
      /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(current.name)
      ? current.name
      : "Error"
    const code = (typeof current.code === "string" &&
      /^[A-Za-z0-9_.-]{1,64}$/.test(current.code)) ||
      (typeof current.code === "number" && Number.isSafeInteger(current.code))
      ? current.code
      : null
    chain.push({
      name,
      code,
    })
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}

function createAccountingFailureDetails(error) {
  const context = error?.context ?? {}
  const execution = typeof context.executionId === "string"
    ? {
      id: context.executionId,
      tradeId: context.tradeId,
      side: context.side,
      executedAt: context.executedAt,
    }
    : undefined
  const accountingFacts = {}
  for (const field of ["inventoryDebit", "remainingInventory", "quoteValue"]) {
    if (typeof context[field] === "string") {
      accountingFacts[field] = context[field]
    }
  }
  return {
    ...(execution === undefined ? {} : { execution }),
    ...(typeof error?.code === "string" ? { accountingFailure: error.code } : {}),
    ...(Object.keys(accountingFacts).length === 0 ? {} : { accountingFacts }),
  }
}

function createLedgerMarketFailureKey({ scope, market } = {}) {
  return JSON.stringify([
    scope?.environment ?? null,
    scope?.providerIdentity?.providerType ?? null,
    scope?.providerIdentity?.providerInstanceId ?? null,
    scope?.providerIdentity?.accountId ?? null,
    market?.id ?? null,
  ])
}

function createLedgerFailureKey({ scope, market, errorCode, error } = {}) {
  return JSON.stringify([
    createLedgerMarketFailureKey({
      scope,
      market,
    }),
    errorCode,
    error?.context?.executionId ?? error?.context?.tradeId ?? null,
  ])
}

export function pruneLedgerFailureLogState(failureLogState) {
  if (failureLogState.size > MAX_RETAINED_LEDGER_FAILURES) {
    failureLogState.delete(failureLogState.keys().next().value)
  }
}

function reportRateLimitedLedgerFailure({
  logger,
  entry,
  scope,
  market,
  error,
  failureLogState,
  now,
} = {}) {
  const { errorCode } = entry
  const key = createLedgerFailureKey({
    scope,
    market,
    errorCode,
    error,
  })
  const timestamp = now()
  const previous = failureLogState.get(key)
  if (
    previous &&
    previous.errorCode === errorCode &&
    timestamp - previous.lastLoggedAt < LEDGER_FAILURE_LOG_INTERVAL_MS
  ) {
    previous.suppressedCount += 1
    return
  }
  if (previous?.suppressedCount > 0) {
    entry.suppressedCount = previous.suppressedCount
  }
  logger?.error?.(entry)
  failureLogState.set(key, {
    errorCode,
    lastLoggedAt: timestamp,
    suppressedCount: 0,
    marketKey: createLedgerMarketFailureKey({
      scope,
      market,
    }),
  })
  pruneLedgerFailureLogState(failureLogState)
}

function logLedgerQueryRecovery({ logger, scope, market, failureLogState } = {}) {
  try {
    const marketKey = createLedgerMarketFailureKey({
      scope,
      market,
    })
    const recoveredFailures = []
    for (const [key, state] of failureLogState) {
      if (state.marketKey === marketKey) {
        recoveredFailures.push(state)
        failureLogState.delete(key)
      }
    }
    if (recoveredFailures.length === 0) {
      return
    }
    const previousErrorCodes = [...new Set(recoveredFailures.map((state) => state.errorCode))].slice(0, 8)
    let suppressedCount = 0
    for (const failure of recoveredFailures) {
      suppressedCount += failure.suppressedCount
    }
    logger?.info?.({
      message: "Ledger market accounting projection recovered",
      component: "ledger-query",
      environment: scope?.environment,
      ...scope?.providerIdentity,
      marketId: market?.id,
      symbol: market?.symbol,
      previousErrorCode: previousErrorCodes[0],
      previousErrorCodes,
      suppressedCount,
    })
  } catch {
    // Recovery diagnostics must not interrupt Dashboard queries.
  }
}

function createLedgerQueryFailureEntry({ message, scope, market, error } = {}) {
  return {
    message,
    component: "ledger-query",
    environment: scope?.environment,
    ...scope?.providerIdentity,
    marketId: market?.id,
    symbol: market?.symbol,
    errorName: error?.name ?? "Error",
    errorCode: error?.code ?? "LEDGER_QUERY_FAILED",
    causeChain: describeLedgerQueryErrorChain(error),
    ...createAccountingFailureDetails(error),
  }
}

function logLedgerQueryFailure({
  logger,
  level = "error",
  message,
  scope,
  market,
  error,
  failureLogState,
  now = Date.now,
} = {}) {
  try {
    const entry = createLedgerQueryFailureEntry({
      message,
      scope,
      market,
      error,
    })
    const shouldRateLimit = level === "error" && failureLogState instanceof Map
    if (shouldRateLimit) {
      reportRateLimitedLedgerFailure({
        logger,
        entry,
        scope,
        market,
        error,
        failureLogState,
        now,
      })
      return
    }
    logger?.[level]?.(entry)
  } catch {
    // Read-model diagnostics must not interrupt Dashboard queries.
  }
}

function createAsset(record) {
  return new Asset({
    id: record.id,
    code: record.code,
  })
}

function createMoney(record) {
  return new Money({
    amount: record.amount,
    asset: createAsset(record.asset),
  })
}

function createMarket(record) {
  return new Market({
    venue: record.venue,
    symbol: record.symbol,
    baseAsset: createAsset(record.baseAsset),
    quoteAsset: createAsset(record.quoteAsset),
  })
}

function createCommission(record) {
  return new Commission({
    amount: createMoney(record.amount),
    ...(record.quoteValue === null ? {} : {
      quoteValue: createMoney(record.quoteValue),
    }),
  })
}

function createFill({ record, market } = {}) {
  return new Fill({
    tradeId: record.tradeId,
    brokerOrderId: record.brokerOrderId,
    clientOrderId: record.clientOrderId,
    providerType: record.providerType,
    providerInstanceId: record.providerInstanceId,
    accountId: record.accountId,
    market,
    side: record.side,
    price: createMoney(record.price),
    quantity: new Quantity({
      amount: record.quantity.amount,
      asset: createAsset(record.quantity.asset),
    }),
    quoteQuantity: createMoney(record.quoteQuantity),
    executedAt: record.executedAt,
    commissions: record.commissions.map(createCommission),
    commissionStatus: record.commissionStatus,
    ...(record.liquidityRole === null ? {} : {
      liquidityRole: record.liquidityRole,
    }),
  })
}

async function listAllExecutions({ executionRepository, scope } = {}) {
  const executions = []
  let offset = 0
  while (true) {
    const page = await executionRepository.listExecutions({
      scope,
      direction: "asc",
      limit: EXECUTION_PAGE_SIZE,
      offset,
    })
    executions.push(...page)
    if (page.length < EXECUTION_PAGE_SIZE) {
      return executions
    }
    offset += page.length
  }
}

function groupExecutionsByMarket(executions) {
  const groups = new Map()
  for (const execution of executions) {
    if (!groups.has(execution.marketId)) {
      groups.set(execution.marketId, [])
    }
    groups.get(execution.marketId).push(execution)
  }
  return groups
}

function createScopeMetadata(scope) {
  return {
    environment: scope.environment,
    providerType: scope.providerIdentity.providerType,
    providerInstanceId: scope.providerIdentity.providerInstanceId,
    accountId: scope.providerIdentity.accountId,
  }
}

function createExecutionCounts(records) {
  return {
    executionCount: records.length,
    buyExecutionCount: records.filter((execution) => execution.side === "BUY").length,
    sellExecutionCount: records.filter((execution) => execution.side === "SELL").length,
  }
}

function createUnavailableSummary({ record, records, scope, error } = {}) {
  const market = record?.market && typeof record.market === "object"
    ? record.market
    : {}
  return Object.freeze({
    ...createScopeMetadata(scope),
    marketId: typeof record?.marketId === "string" ? record.marketId : null,
    symbol: typeof market.symbol === "string" ? market.symbol : null,
    baseAssetCode: typeof market.baseAsset?.code === "string" ? market.baseAsset.code : null,
    quoteAssetCode: typeof market.quoteAsset?.code === "string" ? market.quoteAsset.code : null,
    accountingStatus: "unavailable",
    ...createExecutionCounts(records),
    errorCode: error?.code ?? "LEDGER_ACCOUNTING_UNAVAILABLE",
  })
}

async function resolvePositionValuation({ currentPriceReader, market, scope, summary, logger } = {}) {
  if (typeof currentPriceReader !== "function") {
    return {
      currentPrice: null,
      unrealizedProfitLoss: null,
      valuationStatus: "unavailable",
    }
  }
  try {
    const price = await currentPriceReader({
      market,
      scope,
    })
    const amount = typeof price === "string" ? price : price?.amount
    if (typeof amount !== "string") {
      return {
        currentPrice: null,
        unrealizedProfitLoss: null,
        valuationStatus: "unavailable",
      }
    }
    const marketValue = multiplyDecimal({
      left: amount,
      right: summary.remainingQuantity,
    })
    return {
      currentPrice: amount,
      unrealizedProfitLoss: subtractDecimal({
        left: marketValue,
        right: summary.remainingCostBasis,
      }),
      valuationStatus: "available",
    }
  } catch (error) {
    logLedgerQueryFailure({
      logger,
      level: "warn",
      message: "Ledger position valuation is unavailable",
      scope,
      market,
      error,
    })
    return {
      currentPrice: null,
      unrealizedProfitLoss: null,
      valuationStatus: "unavailable",
    }
  }
}

function createMarketSummary({ records, scope, market, summary } = {}) {
  return Object.freeze({
    ...createScopeMetadata(scope),
    symbol: market.symbol,
    baseAssetCode: market.baseAsset.code,
    quoteAssetCode: market.quoteAsset.code,
    accountingStatus: "available",
    ...createExecutionCounts(records),
    ...summary,
  })
}

function createMarketPosition({ scope, market, summary, valuation } = {}) {
  return Object.freeze({
    ...createScopeMetadata(scope),
    marketId: summary.marketId,
    symbol: market.symbol,
    baseAssetCode: market.baseAsset.code,
    quoteAssetCode: market.quoteAsset.code,
    remainingQuantity: summary.remainingQuantity,
    averageEntryPrice: summary.averageEntryPrice,
    remainingCostBasis: summary.remainingCostBasis,
    feesByAsset: summary.feesByAsset,
    ...valuation,
  })
}

function createUnavailableMarketProjection({ firstRecord, records, scope, market, error, logger, failureLogState, now } = {}) {
  const diagnosticMarket = market ?? {
    id: firstRecord?.marketId,
    symbol: firstRecord?.market?.symbol,
  }
  logLedgerQueryFailure({
    logger,
    message: "Ledger market accounting projection is unavailable",
    scope,
    market: diagnosticMarket,
    error,
    failureLogState,
    now,
  })
  return {
    marketSummary: createUnavailableSummary({
      record: firstRecord,
      records,
      scope,
      error,
    }),
    position: null,
  }
}

async function createMarketProjection({ records, scope, currentPriceReader, logger, failureLogState, now } = {}) {
  const [firstRecord] = records
  let market
  try {
    market = createMarket(firstRecord.market)
    const fills = records.map((record) => createFill({
      record,
      market,
    }))
    const summary = calculateMarketLedger({
      market,
      fills,
    })
    const marketSummary = createMarketSummary({
      records,
      scope,
      market,
      summary,
    })
    logLedgerQueryRecovery({
      logger,
      scope,
      market,
      failureLogState,
    })
    if (!summary.hasActivePosition) {
      return {
        marketSummary,
        position: null,
      }
    }
    const valuation = await resolvePositionValuation({
      currentPriceReader,
      market,
      scope,
      summary,
      logger,
    })
    return {
      marketSummary,
      position: createMarketPosition({
        scope,
        market,
        summary,
        valuation,
      }),
    }
  } catch (error) {
    return createUnavailableMarketProjection({
      firstRecord,
      records,
      scope,
      market,
      error,
      logger,
      failureLogState,
      now,
    })
  }
}

async function listRecentExecutions({ executionRepository, scope, historyLimit } = {}) {
  return executionRepository.listExecutions({
    scope,
    direction: "desc",
    limit: historyLimit,
    offset: 0,
  })
}

const PENDING_LEDGER_ORDER_STATUSES = new Set(["NEW", "OPEN", "PENDING", "PARTIALLY_FILLED", "UNKNOWN"])

function createCompactMarketSummary({ record, scope, market } = {}) {
  return Object.freeze({
    ...createScopeMetadata(scope),
    marketId: record.marketId,
    symbol: market.symbol,
    baseAssetCode: market.baseAsset.code,
    quoteAssetCode: market.quoteAsset.code,
    accountingStatus: "available",
    projectionVersion: record.projectionVersion,
    lastOrderId: record.lastOrderId,
    lastTradeId: record.lastTradeId,
    lastExecutedAt: record.lastExecutedAt,
    coverage: record.coverage,
    ...record.summary,
  })
}

function resolvePendingOrderReconciliationState(record) {
  if (record.reconciliationState) {
    return record.reconciliationState
  }
  return PENDING_LEDGER_ORDER_STATUSES.has(record.status)
    ? "pending"
    : "awaiting_fill_reconciliation"
}

function createPendingOrderIdentity(record) {
  return {
    marketId: record.market?.id ?? null,
    symbol: record.symbol ?? record.market?.symbol ?? null,
    brokerOrderId: record.brokerOrderId,
    clientOrderId: record.clientOrderId ?? null,
    side: record.side,
    status: record.status,
    reconciliationState: resolvePendingOrderReconciliationState(record),
  }
}

function createPendingOrderQuantities(record) {
  return {
    price: record.price ?? null,
    quantity: record.quantity ?? null,
    executedQuantity: record.executedQuantity ?? null,
    reconciledFillQuantity: record.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: record.lastReconciledTradeId ?? null,
    remainingQuantity: record.remainingQuantity ?? null,
    createdAt: record.createdAt ?? null,
    updatedAt: record.updatedAt ?? null,
  }
}

function createCompactPendingOrder({ record, scope } = {}) {
  return Object.freeze({
    ...createScopeMetadata(scope),
    ...createPendingOrderIdentity(record),
    ...createPendingOrderQuantities(record),
  })
}

function createUnavailableCompactProjection({ record, scope, error, logger, failureLogState, now } = {}) {
  logLedgerQueryFailure({
    logger,
    message: "Ledger compact position projection is unavailable",
    scope,
    market: record?.market,
    error,
    failureLogState,
    now,
  })
  return {
    marketSummary: Object.freeze({
      ...createScopeMetadata(scope),
      marketId: record?.marketId ?? null,
      symbol: record?.symbol ?? null,
      accountingStatus: "unavailable",
      coverage: record?.coverage ?? null,
      errorCode: error?.code ?? "LEDGER_COMPACT_POSITION_UNAVAILABLE",
    }),
    position: null,
  }
}

async function createCompactMarketProjection({ record, scope, currentPriceReader, logger, failureLogState, now } = {}) {
  let market
  try {
    market = createMarket(record.market)
    const {summary} = record
    if (!summary || summary.marketId !== record.marketId) {
      throw new TypeError("Compact Ledger position summary does not match its market identity")
    }
    const marketSummary = createCompactMarketSummary({
      record,
      scope,
      market,
    })
    if (!summary.hasActivePosition) {
      return {
        marketSummary,
        position: null,
      }
    }
    const valuation = await resolvePositionValuation({
      currentPriceReader,
      market,
      scope,
      summary,
      logger,
    })
    return {
      marketSummary,
      position: createMarketPosition({
        scope,
        market,
        summary,
        valuation,
      }),
    }
  } catch (error) {
    return createUnavailableCompactProjection({
      record,
      scope,
      error,
      logger,
      failureLogState,
      now,
    })
  }
}

async function loadCompactAccountRecords({ account, positionRepository, orderRepository, executionRepository } = {}) {
  const scope = {
    environment: account.environment,
    providerIdentity: account.providerIdentity,
  }
  const [positionRecords, pendingOrderRecords, syncStatus] = await Promise.all([
    positionRepository.listPositions({ scope }),
    orderRepository.listPendingOrders({
      providerIdentity: account.providerIdentity,
      environment: account.environment,
    }),
    executionRepository.getSyncStatus({ scope }),
  ])
  return {
    scope,
    positionRecords,
    pendingOrderRecords,
    syncStatus,
  }
}

function createCompactAccountProjection({ loaded, projections } = {}) {
  return {
    executions: [],
    marketSummaries: projections.map((projection) => projection.marketSummary),
    positions: projections.flatMap((projection) =>
      projection.position === null ? [] : [projection.position]),
    pendingOrders: loaded.pendingOrderRecords.map((record) =>
      createCompactPendingOrder({
        record,
        scope: loaded.scope,
      })),
    syncStatus: {
      ...createScopeMetadata(loaded.scope),
      status: loaded.syncStatus,
    },
  }
}

async function createCompactAccountSnapshot(input) {
  const loaded = await loadCompactAccountRecords(input)
  const projections = await Promise.all(loaded.positionRecords.map((record) =>
    createCompactMarketProjection({
      record,
      scope: loaded.scope,
      currentPriceReader: input.currentPriceReader,
      logger: input.logger,
      failureLogState: input.failureLogState,
      now: input.now,
    })))
  return createCompactAccountProjection({
    loaded,
    projections,
  })
}

async function createAccountSnapshot({ account, executionRepository, positionRepository, orderRepository, currentPriceReader, historyLimit, logger, failureLogState, now } = {}) {
  if (positionRepository && orderRepository) {
    return createCompactAccountSnapshot({
      account,
      executionRepository,
      positionRepository,
      orderRepository,
      currentPriceReader,
      logger,
      failureLogState,
      now,
    })
  }
  const scope = {
    environment: account.environment,
    providerIdentity: account.providerIdentity,
  }
  const [allExecutions, recentExecutions, syncStatus] = await Promise.all([
    listAllExecutions({
      executionRepository,
      scope,
    }),
    listRecentExecutions({
      executionRepository,
      scope,
      historyLimit,
    }),
    executionRepository.getSyncStatus({ scope }),
  ])
  const groups = groupExecutionsByMarket(allExecutions)
  const projections = await Promise.all([...groups.values()].map((records) =>
    createMarketProjection({
      records,
      scope,
      currentPriceReader,
      logger,
      failureLogState,
      now,
    })))
  return {
    executions: recentExecutions,
    marketSummaries: projections.map((projection) => projection.marketSummary),
    positions: projections.flatMap((projection) =>
      projection.position === null ? [] : [projection.position]),
    syncStatus: {
      ...createScopeMetadata(scope),
      status: syncStatus,
    },
  }
}

export function createLedgerQueries({ executionRepository, positionRepository, orderRepository, currentPriceReader, logger = defaultLogger, now = Date.now } = {}) {
  assertLedgerExecutionQueryRepository({ repository: executionRepository })
  if (typeof now !== "function") {
    throw new TypeError("Ledger query clock must be a function")
  }
  const failureLogState = new Map()
  return Object.freeze({
    async getSnapshot({ accounts, historyLimit = DEFAULT_HISTORY_LIMIT } = {}) {
      if (!Array.isArray(accounts)) {
        throw new TypeError("Ledger snapshot requires configured account scopes")
      }
      if (!Number.isSafeInteger(historyLimit) || historyLimit < 1 || historyLimit > 500) {
        throw new TypeError("Ledger history limit must be between 1 and 500")
      }
      const snapshots = await Promise.all(accounts.map((account) =>
        createAccountSnapshot({
          account,
          executionRepository,
          positionRepository,
          orderRepository,
          currentPriceReader,
          historyLimit,
          logger,
          failureLogState,
          now,
        })))
      return Object.freeze({
        marketSummaries: Object.freeze(snapshots.flatMap((snapshot) => snapshot.marketSummaries)),
        positions: Object.freeze(snapshots.flatMap((snapshot) => snapshot.positions)),
        executions: Object.freeze(snapshots.flatMap((snapshot) => snapshot.executions)),
        pendingOrders: Object.freeze(snapshots.flatMap((snapshot) => snapshot.pendingOrders ?? [])),
        syncStatuses: Object.freeze(snapshots.map((snapshot) => snapshot.syncStatus)),
        executionHistoryAvailable: !(positionRepository && orderRepository),
      })
    },
  })
}
