import { fetchAccountTradeHistory } from "../fetch-account-trade-history.js"
import { toResult } from "@coinzilla/utils"
import { DEFAULT_PAGE_SIZE, DEFAULT_REQUEST_DELAY_MS } from "./constants.js"
import { createHistoryDiagnostics } from "./helpers/create-history-diagnostics.js"
import { resolveBrokerHistoryCapabilities } from "./helpers/resolve-broker-history-capabilities.js"
import { requireNumericCursor, validateOptions } from "./helpers/validate-input.js"
import { persistMarketFillPage } from "./sync-fills.js"
import { fetchOrderHistoryForMarket } from "./sync-orders.js"

const PENDING_ORDER_STATUSES = new Set([
  "NEW",
  "OPEN",
  "PENDING",
  "PARTIALLY_FILLED",
  "UNKNOWN",
])

function createBestEffortProgressCallback(onProgress) {
  if (typeof onProgress !== "function") {
    return undefined
  }
  return async (diagnostics) => {
    try {
      await onProgress(diagnostics)
    } catch {
      // Progress is observational; a status-store outage must not abort broker-history retrieval.
    }
  }
}

function createInput(input = {}) {
  const repositories = input.repositories ?? {
    orderRepository: input.orderRepository,
    fillRepository: input.fillRepository,
    cursorRepository: input.cursorRepository,
  }
  return {
    ...input,
    onProgress: createBestEffortProgressCallback(input.onProgress),
    repositories,
    orderRepository: input.orderRepository ?? repositories.orderRepository,
    fillRepository: input.fillRepository ?? repositories.fillRepository,
    cursorRepository: input.cursorRepository ?? repositories.cursorRepository,
    forceRebuild: input.forceRebuild ?? false,
    skipOpenOrdersSnapshot: input.skipOpenOrdersSnapshot
      ?? resolveBrokerHistoryCapabilities({ broker: input.broker }).skipOpenOrdersSnapshot,
    getMarketMetadata: input.getMarketMetadata ?? input.broker?.getMarketMetadata,
    limit: input.limit ?? DEFAULT_PAGE_SIZE,
    requestDelayMs: input.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS,
    sleep: input.sleep ?? (({ durationMs }) => new Promise((resolve) => setTimeout(resolve, durationMs))),
    now: input.now ?? Date.now,
  }
}

function createInitialState({ symbols, onProgress, startedAt, now } = {}) {
  return {
    startedAt,
    now,
    symbols,
    onProgress,
    marketsAttempted: [],
    marketsQueried: [],
    orderMarketsQueried: [],
    fillMarketsQueried: [],
    marketsFailed: [],
    requestCount: 0,
    orderPagesChecked: 0,
    fillPagesChecked: 0,
    ordersObserved: 0,
    ordersPersisted: 0,
    fillsObserved: 0,
    fillsPersisted: 0,
    openOrdersSnapshotAvailable: true,
    lastPersistedOrderId: null,
    lastPersistedOrderMarket: null,
    lastPersistedTradeId: null,
    lastExecutedAt: null,
    currentMarket: null,
    currentMarketStartedAt: null,
    currentHistoryType: null,
    currentOperation: null,
    currentPageCursor: null,
    currentRecordIndex: null,
    currentBrokerOrderId: null,
    currentClientOrderId: null,
    currentTradeId: null,
    currentConflictDetails: null,
    failures: [],
  }
}

function resetCurrentMarketContext(state) {
  state.currentHistoryType = null
  state.currentOperation = null
  state.currentPageCursor = null
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
  state.currentConflictDetails = null
  state.currentMarketStartedAt = null
}

function createFailureSnapshot({ state, error, startedAt, completedAt } = {}) {
  const diagnostics = createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  })
  return Object.freeze({
    ...diagnostics,
    status: "failed",
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
    errorCode: error?.code ?? "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    errorMessage: error?.message ?? String(error),
  })
}

function resolveMarket({ input, symbol } = {}) {
  const metadata = input.getMarketMetadata({ symbol })
  const market = metadata?.market ?? metadata
  if (!market || market.symbol !== symbol) {
    throw new Error(`Canonical market metadata is unavailable for ${symbol}; account trade history cannot be synchronized safely`)
  }
  return market
}

function resolveTradeHistoryCursor({ cursor, symbol } = {}) {
  if (cursor.lastTradeId === null || cursor.lastTradeId === undefined) {
    return {
      fromIdBySymbol: undefined,
      lastExecutedAtBySymbol: undefined,
    }
  }
  const lastTradeId = requireNumericCursor({
    value: cursor.lastTradeId,
    field: "stored trade ID",
    symbol,
  })
  if (lastTradeId >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`Stored broker trade history cursor cannot advance for ${symbol}`)
  }
  return {
    fromIdBySymbol: {
      [symbol]: lastTradeId + 1,
    },
    lastExecutedAtBySymbol: cursor.lastExecutedAt === null || cursor.lastExecutedAt === undefined
      ? undefined
      : {
        [symbol]: cursor.lastExecutedAt,
      },
  }
}

async function removeReconciledTerminalOrders({ repositories, providerIdentity, environment, symbol, state } = {}) {
  const orders = await repositories.orderRepository.listPendingOrders({
    providerIdentity,
    environment,
  })
  const terminalOrders = orders.filter((order) =>
    order.symbol === symbol && !PENDING_ORDER_STATUSES.has(order.status))
  for (const order of terminalOrders) {
    state.currentHistoryType = "orders"
    state.currentOperation = "TERMINAL_ORDER_RECONCILIATION"
    state.currentBrokerOrderId = order.brokerOrderId
    state.currentClientOrderId = order.clientOrderId ?? null
    await repositories.orderRepository.removeReconciledTerminalOrder({
      record: order,
      fillsReconciled: true,
    })
  }
}

function createTradeHistoryCallbacks({ input, symbol, state } = {}) {
  return {
    onRequest: ({ fromId }) => {
      state.requestCount += 1
      state.fillPagesChecked += 1
      state.currentHistoryType = "fills"
      state.currentOperation = "TRADE_HISTORY_FETCH"
      state.currentPageCursor = fromId === null ? "start" : String(fromId)
      state.currentRecordIndex = null
      state.currentBrokerOrderId = null
      state.currentClientOrderId = null
      state.currentTradeId = null
    },
    onPage: async ({ fills, lastTradeId, lastExecutedAt }) => {
      state.fillsObserved += fills.length
      state.currentHistoryType = "fills"
      state.currentOperation = "FILL_PAGE_PERSIST"
      state.currentPageCursor = lastTradeId
      state.currentTradeId = fills.at(-1)?.tradeId ?? null
      await persistMarketFillPage({
        fills,
        repositories: input.repositories,
        providerIdentity: input.providerIdentity,
        environment: input.environment,
        now: input.now,
        state,
        lastTradeId,
        lastExecutedAt,
      })
      state.currentOperation = "TRADE_CURSOR_SAVE"
      await input.repositories.cursorRepository.saveTradeCursor({
        providerIdentity: input.providerIdentity,
        environment: input.environment,
        symbol,
        lastTradeId,
        lastExecutedAt,
        updatedAt: new Date(input.now()).toISOString(),
      })
      await state.onProgress?.(createHistoryDiagnostics({
        state,
        historyPagesComplete: false,
      }))
    },
  }
}

async function fetchAndPersistMarketFills({ input, symbol, market, orderCursor, state } = {}) {
  const tradeCursor = resolveTradeHistoryCursor({
    cursor: orderCursor,
    symbol,
  })
  state.currentHistoryType = "fills"
  state.currentOperation = "TRADE_HISTORY_FETCH"
  const callbacks = createTradeHistoryCallbacks({
    input,
    symbol,
    state,
  })
  const tradeHistory = await fetchAccountTradeHistory({
    broker: input.broker,
    markets: [market],
    startTime: 0,
    ...tradeCursor,
    limit: input.limit,
    requestDelayMs: input.requestDelayMs,
    sleep: input.sleep,
    collectFills: false,
    ...callbacks,
  })
  if (tradeHistory.ok !== true) {
    throw tradeHistory.errors?.[0] ?? new Error(`Unable to fetch complete available broker trade history for ${symbol}`)
  }
  state.fillMarketsQueried.push(symbol)
}

async function saveCompletedOrderHistoryCursor({ input, symbol, orderCursor, state } = {}) {
  if (orderCursor.lastOrderId === null || orderCursor.lastOrderId === undefined) {
    return
  }
  state.currentHistoryType = "orders"
  state.currentOperation = "ORDER_CURSOR_SAVE"
  state.currentPageCursor = String(orderCursor.orderId)
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
  await input.repositories.cursorRepository.saveOrderCursor({
    providerIdentity: input.providerIdentity,
    environment: input.environment,
    symbol,
    lastOrderId: String(orderCursor.lastOrderId),
    updatedAt: new Date(input.now()).toISOString(),
  })
}

function isHistoryIdentityConflict({ error } = {}) {
  return resolveMarketFailureCause({ error })?.code === "HARVESTER_BROKER_HISTORY_IDENTITY_CONFLICT"
}

async function synchronizeMarketFillsAfterOrderCursor({
  input,
  symbol,
  market,
  orderCursor,
  state,
} = {}) {
  let fillError
  try {
    await fetchAndPersistMarketFills({
      input,
      symbol,
      market,
      orderCursor,
      state,
    })
  } catch (error) {
    fillError = error
  }
  if (!fillError || isHistoryIdentityConflict({ error: fillError })) {
    const fillFailureState = fillError ? {
      currentHistoryType: state.currentHistoryType,
      currentOperation: state.currentOperation,
      currentPageCursor: state.currentPageCursor,
      currentRecordIndex: state.currentRecordIndex,
      currentBrokerOrderId: state.currentBrokerOrderId,
      currentClientOrderId: state.currentClientOrderId,
      currentTradeId: state.currentTradeId,
    } : null
    try {
      await saveCompletedOrderHistoryCursor({
        input,
        symbol,
        orderCursor,
        state,
      })
    } catch (cursorError) {
      if (fillError) {
        throw new AggregateError(
          [fillError, cursorError],
          "Broker fill validation and order cursor persistence both failed",
          { cause: cursorError },
        )
      }
      throw cursorError
    }
    if (fillFailureState) {
      Object.assign(state, fillFailureState)
    }
  }
  if (fillError) {
    throw fillError
  }
}

async function completeMarketHistoryReconciliation({ input, symbol, state } = {}) {
  state.currentHistoryType = "fills"
  state.currentOperation = "MARKET_HISTORY_RECONCILIATION"
  await input.repositories.cursorRepository.markHistoryReconciled({
    providerIdentity: input.providerIdentity,
    environment: input.environment,
    symbol,
    version: 1,
    updatedAt: new Date(input.now()).toISOString(),
  })
  await removeReconciledTerminalOrders({
    repositories: input.repositories,
    providerIdentity: input.providerIdentity,
    environment: input.environment,
    symbol,
    state,
  })
  state.marketsQueried.push(symbol)
  resetCurrentMarketContext(state)
}

async function synchronizeMarket({ input, symbol, state } = {}) {
  state.currentMarket = symbol
  const ordersObservedBefore = state.ordersObserved
  const market = resolveMarket({
    input,
    symbol,
  })
  const orderCursor = await fetchOrderHistoryForMarket({
    broker: input.broker,
    symbol,
    repositories: input.repositories,
    providerIdentity: input.providerIdentity,
    environment: input.environment,
    limit: input.limit,
    requestDelayMs: input.requestDelayMs,
    sleep: input.sleep,
    now: input.now,
    state,
    forceRebuild: input.forceRebuild === true,
    skipOpenOrdersSnapshot: input.skipOpenOrdersSnapshot,
  })
  state.orderMarketsQueried.push(symbol)
  if (state.ordersObserved > ordersObservedBefore) {
    await synchronizeMarketFillsAfterOrderCursor({
      input,
      symbol,
      market,
      orderCursor,
      state,
    })
  }
  await completeMarketHistoryReconciliation({
    input,
    symbol,
    state,
  })
}

function createMarketFailureCheckpoint({ state } = {}) {
  return {
    pageCursor: state.currentPageCursor ?? undefined,
    brokerOrderId: state.currentBrokerOrderId ?? undefined,
    clientOrderId: state.currentClientOrderId ?? undefined,
    tradeId: state.currentTradeId ?? undefined,
    recordIndex: state.currentRecordIndex ?? undefined,
    lastPersistedOrderId: state.lastPersistedOrderId ?? undefined,
    lastPersistedOrderMarket: state.lastPersistedOrderMarket ?? undefined,
    lastPersistedTradeId: state.lastPersistedTradeId ?? undefined,
  }
}

function resolveMarketFailureCause({ error } = {}) {
  let cause = error
  const visited = new Set()
  while (cause && !visited.has(cause)) {
    visited.add(cause)
    cause = cause.cause ?? cause.errors?.[0] ?? cause
    if (cause === error || visited.has(cause)) {
      break
    }
  }
  return cause ?? error
}

function getSafeStackLocation(error) {
  const frames = typeof error?.stack === "string" ? error.stack.split("\n").slice(1) : []
  for (const frame of frames) {
    const match = frame.match(/([A-Za-z0-9_.-]+\.js:\d+:\d+)/)
    if (match) {
      return match[1]
    }
  }
  return undefined
}

function createMarketFailureErrorFields({ cause, error, state } = {}) {
  const stackLocation = getSafeStackLocation(error)
  const marketDurationMs = Number.isSafeInteger(state.currentMarketStartedAt)
    ? Math.max(0, state.now() - state.currentMarketStartedAt)
    : undefined
  return {
    errorName: cause?.name ?? error?.name ?? "Error",
    ...(error?.cause instanceof Error ? { causeName: error.cause.name } : {}),
    ...(stackLocation ? { stackLocation } : {}),
    ...(marketDurationMs === undefined ? {} : { marketDurationMs }),
    retryable: cause?.retryable === true,
    errorCode: cause?.code ?? error?.code ?? null,
    errorMessage: cause?.message ?? error?.message ?? "Broker history synchronization failed",
  }
}

function createMarketFailureRecord({ symbol, error, state } = {}) {
  const cause = resolveMarketFailureCause({ error })
  return {
    market: symbol,
    historyType: state.currentHistoryType ?? "orders",
    failureStage: state.currentOperation ?? "MARKET_HISTORY_SYNC",
    ...createMarketFailureCheckpoint({ state }),
    ...(state.currentConflictDetails ?? {}),
    ...createMarketFailureErrorFields({ cause, error, state }),
  }
}

function recordMarketFailure({ symbol, error, state, marketErrors } = {}) {
  state.marketsFailed.push(symbol)
  marketErrors.push(error)
  state.failures.push(createMarketFailureRecord({
    symbol,
    error,
    state,
  }))
}

async function synchronizeConfiguredMarket({ input, symbol, state, marketErrors } = {}) {
  state.marketsAttempted.push(symbol)
  resetCurrentMarketContext(state)
  state.currentMarket = symbol
  state.currentMarketStartedAt = input.now()
  try {
    await synchronizeMarket({
      input,
      symbol,
      state,
    })
  } catch (error) {
    recordMarketFailure({
      symbol,
      error,
      state,
      marketErrors,
    })
  } finally {
    resetCurrentMarketContext(state)
    state.currentMarket = null
  }
}

async function synchronizeConfiguredMarkets({ input, state } = {}) {
  const marketErrors = []
  for (const symbol of input.symbols) {
    await synchronizeConfiguredMarket({
      input,
      symbol,
      state,
      marketErrors,
    })
  }
  return marketErrors
}

export async function synchronizeAccountHistory(options = {}) {
  const input = createInput(options)
  const startedAt = input.now()
  const state = createInitialState({
    symbols: input.symbols,
    onProgress: input.onProgress,
    startedAt,
    now: input.now,
  })
  try {
    validateOptions(input)
    const marketErrors = await synchronizeConfiguredMarkets({
      input,
      state,
    })
    if (marketErrors.length > 0) {
      const cause = new AggregateError(
        marketErrors,
        "One or more configured markets failed broker-history synchronization",
      )
      const error = new Error("Account history synchronization failed for one or more markets", {
        cause,
      })
      error.code = "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED"
      throw error
    }
    return toResult({
      data: Object.freeze({
        ...createHistoryDiagnostics({
          state,
          historyPagesComplete: true,
        }),
        status: "completed",
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date(input.now()).toISOString(),
        errorCode: null,
        errorMessage: null,
      }),
    })
  } catch (error) {
    const failedAt = input.now()
    if (state.currentMarket && !state.marketsFailed.includes(state.currentMarket)) {
      state.marketsFailed.push(state.currentMarket)
    }
    const historyDiagnostics = createFailureSnapshot({
      state,
      error,
      startedAt,
      completedAt: failedAt,
    })
    if (error && typeof error === "object") {
      error.historyDiagnostics = historyDiagnostics
    }
    return toResult({
      error,
      data: historyDiagnostics,
    })
  }
}
