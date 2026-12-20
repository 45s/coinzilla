import { toResult } from "@coinzilla/utils"
import { AccountHistorySynchronizationError } from "./account-history-synchronization-error.js"
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_REQUEST_DELAY_MS,
} from "./constants.js"
import { createHistoryDiagnostics } from "./helpers/create-history-diagnostics.js"
import { validateOptions } from "./helpers/validate-input.js"
import { fetchOrderHistoryForMarket } from "./sync-orders.js"

const defaultSleep = ({ durationMs }) => new Promise((resolve) => {
  setTimeout(resolve, durationMs)
})

function createInput({
  broker,
  symbols,
  providerIdentity,
  environment,
  orderRepository,
  fillRepository,
  cursorRepository,
  limit = DEFAULT_PAGE_SIZE,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
  sleep = defaultSleep,
  now = Date.now,
  onProgress,
} = {}) {
  return {
    broker,
    symbols,
    providerIdentity,
    environment,
    orderRepository,
    fillRepository,
    cursorRepository,
    limit,
    requestDelayMs,
    sleep,
    now,
    onProgress,
  }
}

function normalizeError(error) {
  return error instanceof Error
    ? error
    : new Error(String(error))
}

function getSafeStackLocation(error) {
  const frames = typeof error?.stack === "string" ? error.stack.split("\n").slice(1) : []
  for (const frame of frames) {
    const match = frame.match(/(?:^|\()([^()\s]+\.js:\d+:\d+)\)?$/)
    if (match) {
      return match[1].split(/[\\/]/).at(-1)
    }
  }
  return undefined
}

function createFailureMarketContext({ symbol, state, fallbackStage } = {}) {
  return {
    ...(typeof symbol === "string" ? { market: symbol } : {}),
    historyType: state.currentHistoryType ?? "unknown",
    failureStage: state.currentOperation ?? fallbackStage,
  }
}

function createFailureRecordContext({ state } = {}) {
  return {
    ...(typeof state.currentPageCursor === "string" ? {
      pageCursor: state.currentPageCursor,
    } : {}),
    ...(Number.isSafeInteger(state.currentRecordIndex) ? {
      recordIndex: state.currentRecordIndex,
    } : {}),
    ...(typeof state.currentBrokerOrderId === "string" ? {
      brokerOrderId: state.currentBrokerOrderId,
    } : {}),
    ...(typeof state.currentClientOrderId === "string" ? {
      clientOrderId: state.currentClientOrderId,
    } : {}),
    ...(state.currentConflictDetails ?? {}),
    ...(typeof state.currentTradeId === "string" ? {
      tradeId: state.currentTradeId,
    } : {}),
    ...(typeof state.lastPersistedOrderId === "string" ? {
      lastPersistedOrderId: state.lastPersistedOrderId,
    } : {}),
    ...(typeof state.lastPersistedOrderMarket === "string" ? {
      lastPersistedOrderMarket: state.lastPersistedOrderMarket,
    } : {}),
    ...(typeof state.lastPersistedTradeId === "string" ? {
      lastPersistedTradeId: state.lastPersistedTradeId,
    } : {}),
  }
}

function createFailureErrorContext({ error, marketDurationMs } = {}) {
  const stackLocation = getSafeStackLocation(error)
  return {
    errorName: error.name,
    ...(error.cause instanceof Error ? { causeName: error.cause.name } : {}),
    ...(stackLocation ? { stackLocation } : {}),
    ...(Number.isSafeInteger(marketDurationMs) && marketDurationMs >= 0 ? { marketDurationMs } : {}),
    retryable: error.retryable === true,
    errorCode: typeof error.code === "string" ? error.code : null,
    message: error.message,
  }
}

function createFailureSnapshot({ error, symbol, state, fallbackStage, marketDurationMs }) {
  return Object.freeze({
    ...createFailureMarketContext({ symbol,
state,
fallbackStage }),
    ...createFailureRecordContext({ state }),
    ...createFailureErrorContext({ error,
marketDurationMs }),
  })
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
  state.lastPersistedTradeId = null
}

function captureMarketFailure({ error, symbol, state, marketDurationMs }) {
  const failure = normalizeError(error)
  state.errors.push(failure)
  state.failures.push(createFailureSnapshot({
    error: failure,
    symbol,
    state,
    fallbackStage: "MARKET_SYNCHRONIZATION",
    marketDurationMs,
  }))
  state.marketsFailed.push(symbol)
}

async function synchronizeMarket({ input, state, symbol }) {
  resetCurrentMarketContext(state)
  const startedAt = Date.now()
  state.currentMarket = symbol
  state.marketsAttempted.push(symbol)
  await state.onProgress?.(createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  }))
  try {
    await fetchOrderHistoryForMarket({
      ...input,
      symbol,
      state,
    })
    state.orderMarketsQueried.push(symbol)
    state.fillMarketsQueried.push(symbol)
    state.marketsQueried.push(symbol)
  } catch (error) {
    captureMarketFailure({
      error,
      symbol,
      state,
      marketDurationMs: Math.max(0, Date.now() - startedAt),
    })
  } finally {
    state.currentMarket = null
    resetCurrentMarketContext(state)
    await state.onProgress?.(createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  }))
  }
}

async function synchronizeMarkets({ input, state }) {
  for (const symbol of input.symbols) {
    await synchronizeMarket({
      input,
      state,
      symbol,
    })
  }
}

function createInitialState({ onProgress } = {}) {
  return {
    requestCount: 0,
    orderPagesChecked: 0,
    fillPagesChecked: 0,
    ordersObserved: 0,
    ordersPersisted: 0,
    fillsObserved: 0,
    fillsPersisted: 0,
    marketsAttempted: [],
    orderMarketsQueried: [],
    fillMarketsQueried: [],
    marketsQueried: [],
    marketsFailed: [],
    currentMarket: null,
    onProgress,
    lastExecutedAt: null,
    currentHistoryType: null,
    currentOperation: null,
    currentPageCursor: null,
    currentRecordIndex: null,
    currentBrokerOrderId: null,
    currentClientOrderId: null,
    currentTradeId: null,
    currentConflictDetails: null,
    lastPersistedOrderId: null,
    lastPersistedOrderMarket: null,
    lastPersistedTradeId: null,
    failures: [],
    errors: [],
    orderIds: new Set(),
    fillIds: new Set(),
    ordersByBrokerId: new Map(),
  }
}

function createRepositories({ orderRepository, fillRepository, cursorRepository }) {
  return {
    orderRepository,
    fillRepository,
    cursorRepository,
  }
}

function createUnexpectedFailureResult({ error, state, input }) {
  const failure = normalizeError(error)
  state.failures.push(createFailureSnapshot({
    error: failure,
    symbol: state.currentMarket,
    state,
    fallbackStage: "INPUT_VALIDATION",
  }))
  if (typeof state.currentMarket === "string" && !state.marketsFailed.includes(state.currentMarket)) {
    state.marketsFailed.push(state.currentMarket)
  }
  if (state.errors.length > 0 && Array.isArray(input?.symbols) && input.symbols.length > 0) {
    state.errors.push(failure)
    const diagnostics = createHistoryDiagnostics({
      state,
      historyPagesComplete: false,
    })
    const aggregateError = new AccountHistorySynchronizationError({
      errors: state.errors,
      marketCount: input.symbols.length,
    })
    aggregateError.historyDiagnostics = diagnostics
    return toResult({
      error: aggregateError,
    })
  }
  failure.historyDiagnostics = createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  })
  return toResult({
    error: failure,
  })
}

function createMarketFailureResult({ state, input, diagnostics }) {
  const error = new AccountHistorySynchronizationError({
    errors: state.errors,
    marketCount: input.symbols.length,
  })
  error.historyDiagnostics = diagnostics
  return toResult({
    error,
  })
}

/**
 * Synchronize all exchange-available order and trade history for the supplied
 * Binance markets. The result never certifies the historical market universe
 * or the exchange's retention horizon.
 */
export async function synchronizeAccountHistory(options = {}) {
  const input = createInput(options)
  const state = createInitialState({ onProgress: input.onProgress })
  try {
    validateOptions(input)
    await synchronizeMarkets({
      input: {
        ...input,
        repositories: createRepositories(input),
      },
      state,
    })
  } catch (error) {
    return createUnexpectedFailureResult({
      error,
      state,
      input,
    })
  }

  const diagnostics = createHistoryDiagnostics({
    state,
    historyPagesComplete: state.failures.length === 0,
  })
  if (state.errors.length > 0) {
    return createMarketFailureResult({
      state,
      input,
      diagnostics,
    })
  }
  return toResult({
    data: diagnostics,
  })
}
