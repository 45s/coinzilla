import { Fill, Market } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"

const DEFAULT_PAGE_SIZE = 1000
const DEFAULT_REQUEST_DELAY_MS = 200

const defaultSleep = ({ durationMs }) => new Promise((resolve) => {
  setTimeout(resolve, durationMs)
})

function requireSafeTradeId({ fill, symbol }) {
  const tradeId = fill?.tradeId
  if (typeof tradeId !== "string" || !/^\d+$/.test(tradeId)) {
    throw new TypeError(`Account trade history returned an invalid trade ID for ${symbol}`)
  }
  const normalized = Number(tradeId)
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw new RangeError(`Account trade history trade ID exceeds the safe pagination range for ${symbol}`)
  }
  return normalized
}

function validateMarketCatalog({ markets } = {}) {
  if (!Array.isArray(markets) || markets.length === 0
    || markets.some((market) => !(market instanceof Market))) {
    throw new TypeError("fetchAccountTradeHistory markets must contain at least one canonical Market")
  }
  if (new Set(markets.map((market) => market.symbol)).size !== markets.length) {
    throw new Error("Account trade-history market catalog contains duplicate symbols")
  }
}

function validateCursorMap({ values, field } = {}) {
  if (values === undefined) {
    return
  }
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    throw new TypeError(`Account trade-history ${field} must be a symbol-keyed object`)
  }
}

function validateBrokerAndMarketOptions({ broker, markets, marketUniverseComplete } = {}) {
  if (!broker || typeof broker.getFills !== "function") {
    throw new TypeError("fetchAccountTradeHistory requires broker.getFills")
  }
  validateMarketCatalog({ markets })
  if (marketUniverseComplete === true) {
    throw new Error("fetchAccountTradeHistory cannot certify the historical market universe from a caller-supplied boolean")
  }
}

function validatePageTimingOptions({ startTime, limit, requestDelayMs, sleep } = {}) {
  if (!Number.isSafeInteger(startTime) || startTime < 0) {
    throw new TypeError("Account trade-history startTime must be a non-negative safe integer")
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > DEFAULT_PAGE_SIZE) {
    throw new TypeError("Account trade-history limit must be between 1 and 1000")
  }
  if (!Number.isSafeInteger(requestDelayMs) || requestDelayMs < 0) {
    throw new TypeError("Account trade-history requestDelayMs must be a non-negative safe integer")
  }
  if (typeof sleep !== "function") {
    throw new TypeError("Account trade-history sleep must be a function")
  }
}

function validateStreamingOptions({ collectFills, onPage, onRequest, fromIdBySymbol, lastExecutedAtBySymbol } = {}) {
  if (collectFills !== true && collectFills !== false) {
    throw new TypeError("Account trade-history collectFills must be a boolean")
  }
  if (collectFills === false && typeof onPage !== "function") {
    throw new TypeError("Streaming account trade history requires an onPage callback")
  }
  if (onRequest !== undefined && typeof onRequest !== "function") {
    throw new TypeError("Account trade-history onRequest must be a function")
  }
  validateCursorMap({
    values: fromIdBySymbol,
    field: "fromIdBySymbol",
  })
  validateCursorMap({
    values: lastExecutedAtBySymbol,
    field: "lastExecutedAtBySymbol",
  })
}

function validateFetchOptions(input) {
  validateBrokerAndMarketOptions(input)
  validatePageTimingOptions(input)
  validateStreamingOptions(input)
}

function resolveInitialTradeId({ value, symbol } = {}) {
  if (value === null || value === undefined) {
    return null
  }
  const tradeId = Number(value)
  if (!Number.isSafeInteger(tradeId) || tradeId < 0) {
    throw new TypeError(`Account trade-history fromId cursor is invalid for ${symbol}`)
  }
  return tradeId
}

function resolveInitialExecutedAt({ value, symbol } = {}) {
  if (value === null || value === undefined) {
    return -1
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Account trade-history execution timestamp cursor is invalid for ${symbol}`)
  }
  return value
}

function validateTradeHistoryPage({ result, market, limit }) {
  if (result?.ok !== true || !Array.isArray(result.data)) {
    const providerErrors = Array.isArray(result?.errors) ? result.errors : []
    const details = providerErrors.map((error) => error?.message ?? String(error)).join("; ")
    const [providerError] = providerErrors
    const error = new Error(
      `Unable to fetch complete account trade history for ${market.symbol}${details ? `: ${details}` : ""}`,
      { cause: providerError },
    )
    if (providerError?.code !== undefined) {
      error.code = providerError.code
    }
    throw error
  }
  if (result.data.length > limit) {
    throw new Error(`Account trade history exceeded the requested page size for ${market.symbol}`)
  }
  return result.data
}

function validateMarketFill({ fill, market, startTime, lastTradeId, lastExecutedAt }) {
  if (!(fill instanceof Fill) || fill.market.symbol !== market.symbol) {
    throw new TypeError(`Account trade history returned a non-canonical or wrong-market fill for ${market.symbol}`)
  }
  const numericTradeId = requireSafeTradeId({
    fill,
    symbol: market.symbol,
  })
  if (numericTradeId <= lastTradeId) {
    throw new Error(`Account trade history cursor did not advance strictly for ${market.symbol}`)
  }
  if (!Number.isSafeInteger(fill.executedAt) || fill.executedAt < lastExecutedAt) {
    throw new Error(`Account trade history execution timestamps are missing, invalid, or moved backwards for ${market.symbol}`)
  }
  if (fill.executedAt < startTime) {
    throw new Error(`Account trade history returned an execution before the requested baseline for ${market.symbol}`)
  }
  return numericTradeId
}

function createTradeHistoryQuery({ market, startTime, nextFromId, firstPage, limit } = {}) {
  const query = {
    symbol: market.symbol,
    limit,
  }
  if (firstPage && nextFromId === null) {
    query.startTime = startTime
  } else {
    query.fromId = nextFromId
  }
  return query
}

async function fetchTradeHistoryPage({ broker, market, query, onRequest, pageIndex, state, limit } = {}) {
  await onRequest?.({
    market,
    fromId: query.fromId ?? null,
    startTime: query.startTime ?? null,
    pageIndex,
  })
  const result = await broker.getFills(query)
  state.requestCount += 1
  state.pagesChecked += 1
  return validateTradeHistoryPage({
    result,
    market,
    limit,
  })
}

function advanceTradeHistoryCursor({ page, market, startTime, lastTradeId, lastExecutedAt } = {}) {
  let nextTradeId = lastTradeId
  let nextExecutedAt = lastExecutedAt
  for (const fill of page) {
    nextTradeId = validateMarketFill({
      fill,
      market,
      startTime,
      lastTradeId: nextTradeId,
      lastExecutedAt: nextExecutedAt,
    })
    nextExecutedAt = fill.executedAt
  }
  return {
    lastTradeId: nextTradeId,
    lastExecutedAt: nextExecutedAt,
  }
}

async function consumeTradeHistoryPage({ page, market, cursor, pageIndex, onPage, collectFills, marketFills, state } = {}) {
  if (page.length === 0) {
    return
  }
  state.fillsObserved += page.length
  if (typeof onPage === "function") {
    await onPage({
      market,
      fills: page,
      lastTradeId: String(cursor.lastTradeId),
      lastExecutedAt: cursor.lastExecutedAt,
      pageIndex,
    })
  }
  if (collectFills) {
    marketFills.push(...page)
  }
}

async function fetchAndProcessTradeHistoryPage({
  broker,
  market,
  startTime,
  nextFromId,
  firstPage,
  lastTradeId,
  lastExecutedAt,
  limit,
  onPage,
  onRequest,
  collectFills,
  marketFills,
  pageIndex,
  state,
} = {}) {
  const query = createTradeHistoryQuery({
    market,
    startTime,
    nextFromId,
    firstPage,
    limit,
  })
  const page = await fetchTradeHistoryPage({
    broker,
    market,
    query,
    onRequest,
    pageIndex,
    state,
    limit,
  })
  const cursor = advanceTradeHistoryCursor({
    page,
    market,
    startTime,
    lastTradeId,
    lastExecutedAt,
  })
  await consumeTradeHistoryPage({
    page,
    market,
    cursor,
    pageIndex,
    onPage,
    collectFills,
    marketFills,
    state,
  })
  return {
    pageLength: page.length,
    lastTradeId: cursor.lastTradeId,
    lastExecutedAt: cursor.lastExecutedAt,
  }
}

async function runTradeHistoryPageLoop(input) {
  const marketFills = input.collectFills ? [] : null
  let nextFromId = input.fromId
  let firstPage = true
  let lastTradeId = input.fromId === null ? -1 : input.fromId - 1
  let lastFillExecutedAt = input.lastExecutedAt
  let pageIndex = 0

  while (true) {
    if (input.state.requestCount > 0 && input.requestDelayMs > 0) {
      await input.sleep({ durationMs: input.requestDelayMs })
    }
    const page = await fetchAndProcessTradeHistoryPage({
      broker: input.broker,
      market: input.market,
      startTime: input.startTime,
      nextFromId,
      firstPage,
      lastTradeId,
      lastExecutedAt: lastFillExecutedAt,
      limit: input.limit,
      onPage: input.onPage,
      onRequest: input.onRequest,
      collectFills: input.collectFills,
      marketFills,
      pageIndex,
      state: input.state,
    })
    const {
      pageLength,
      lastTradeId: nextTradeId,
      lastExecutedAt: nextExecutedAt,
    } = page
    lastTradeId = nextTradeId
    lastFillExecutedAt = nextExecutedAt
    if (pageLength > 0) {
      pageIndex += 1
    }
    if (pageLength < input.limit) {
      break
    }
    if (lastTradeId >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`Account trade history cannot safely advance the Binance trade cursor for ${input.market.symbol}`)
    }
    nextFromId = lastTradeId + 1
    firstPage = false
  }
  return {
    fills: marketFills ?? [],
    lastTradeId: lastTradeId < 0 ? null : String(lastTradeId),
    lastExecutedAt: lastFillExecutedAt < 0 ? null : lastFillExecutedAt,
  }
}

async function fetchMarketTradeHistory(input) {
  return runTradeHistoryPageLoop(input)
}

/**
 * Fetch symbol-scoped account trade history for canonical markets.
 * The default mode returns the historical fill array for existing callers.
 * Streaming mode emits one validated, strictly ordered page at a time and
 * retains no per-fill array or identity set in memory.
 *
 * Exhausting pages proves only the supplied symbols were queried. The broker
 * does not expose a verifiable historical market universe or retention horizon.
 */
async function fetchConfiguredMarkets({
  broker,
  markets,
  startTime,
  fromIdBySymbol,
  lastExecutedAtBySymbol,
  limit,
  requestDelayMs,
  sleep,
  onPage,
  onRequest,
  collectFills,
  state,
} = {}) {
  const lastTradeIdBySymbol = {}
  const lastExecutedAtBySymbolResult = {}
  for (const market of markets) {
    const fromId = resolveInitialTradeId({
      value: fromIdBySymbol?.[market.symbol],
      symbol: market.symbol,
    })
    const lastExecutedAt = resolveInitialExecutedAt({
      value: lastExecutedAtBySymbol?.[market.symbol],
      symbol: market.symbol,
    })
    const result = await fetchMarketTradeHistory({
      broker,
      market,
      startTime,
      fromId,
      lastExecutedAt,
      limit,
      requestDelayMs,
      sleep,
      onPage,
      onRequest,
      collectFills,
      state,
    })
    state.fills.push(...result.fills)
    if (result.lastTradeId !== null) {
      lastTradeIdBySymbol[market.symbol] = result.lastTradeId
      lastExecutedAtBySymbolResult[market.symbol] = result.lastExecutedAt
    }
  }
  return {
    lastTradeIdBySymbol,
    lastExecutedAtBySymbol: lastExecutedAtBySymbolResult,
  }
}

function createTradeHistoryResult({ state, markets, startTime, cursors } = {}) {
  return toResult({
    data: Object.freeze({
      fills: Object.freeze(state.fills),
      fillsObserved: state.fillsObserved,
      marketsChecked: markets.length,
      pagesChecked: state.pagesChecked,
      historyPagesComplete: true,
      marketHistoryPagesComplete: true,
      historyScope: markets.length === 1 ? "MARKET" : "MARKETS",
      marketsQueried: Object.freeze(markets.map((market) => market.symbol)),
      historyStartTime: startTime,
      lastTradeIdBySymbol: Object.freeze(cursors.lastTradeIdBySymbol),
      lastExecutedAtBySymbol: Object.freeze(cursors.lastExecutedAtBySymbol),
      marketUniverseComplete: false,
      complete: false,
    }),
  })
}

export async function fetchAccountTradeHistory({
  broker,
  markets,
  startTime,
  fromIdBySymbol,
  lastExecutedAtBySymbol,
  limit = DEFAULT_PAGE_SIZE,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
  sleep = defaultSleep,
  marketUniverseComplete = false,
  collectFills = true,
  onPage,
  onRequest,
} = {}) {
  try {
    const options = {
      broker,
      markets,
      startTime,
      limit,
      requestDelayMs,
      sleep,
      marketUniverseComplete,
      fromIdBySymbol,
      lastExecutedAtBySymbol,
      onPage,
      onRequest,
      collectFills,
    }
    validateFetchOptions(options)
    const state = {
      fills: [],
      fillsObserved: 0,
      pagesChecked: 0,
      requestCount: 0,
    }
    const cursors = await fetchConfiguredMarkets({
      broker,
      markets,
      startTime,
      fromIdBySymbol,
      lastExecutedAtBySymbol,
      limit,
      requestDelayMs,
      sleep,
      onPage,
      onRequest,
      collectFills,
      state,
    })
    return createTradeHistoryResult({
      state,
      markets,
      startTime,
      cursors,
    })
  } catch (error) {
    return toResult({ error })
  }
}
