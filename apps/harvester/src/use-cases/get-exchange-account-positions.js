import { Fill, Market } from "@coinzilla/entities"
import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateMarketLedger } from "../domain/ledger/calculate-market-ledger.js"
import { fetchAccountTradeHistory } from "./fetch-account-trade-history.js"

const HISTORY_START_TIME = 0
const DEFAULT_REQUEST_DELAY_MS = 500
const DEFAULT_PAGE_SIZE = 1000

const defaultSleep = ({ durationMs }) => new Promise((resolve) => {
  setTimeout(resolve, durationMs)
})

function unavailableResult({ account, errorCode = "BINANCE_POSITION_HISTORY_UNAVAILABLE" } = {}) {
  return Object.freeze({
    status: "unavailable",
    source: "BINANCE_SPOT_EXECUTIONS",
    providerInstanceId: account?.providerInstanceId ?? null,
    accountId: account?.accountId ?? null,
    environment: account?.environment ?? null,
    historyStartTime: HISTORY_START_TIME,
    marketsQueried: Object.freeze([]),
    marketHistoryPagesComplete: false,
    marketUniverseComplete: false,
    complete: false,
    observedAt: new Date().toISOString(),
    errorCode,
    positions: Object.freeze([]),
  })
}

function createFees(fills) {
  const totals = new Map()
  for (const fill of fills) {
    for (const commission of fill.commissions) {
      const { asset, amount } = commission.amount
      const previous = totals.get(asset.code) ?? "0"
      totals.set(asset.code, addDecimal({
        left: previous,
        right: amount,
      }))
    }
  }
  return Object.freeze([...totals.entries()].map(([assetCode, amount]) => Object.freeze({
    assetCode,
    amount,
  })))
}

function scopeBrokerFill({ fill, account } = {}) {
  const { providerIdentity: identity } = account
  const suppliedIdentity = [fill.providerType, fill.providerInstanceId, fill.accountId]
  if (suppliedIdentity.some((value) => value !== undefined)
    && suppliedIdentity.some((value) => value === undefined)) {
    throw new TypeError("Binance trade history returned incomplete account provenance")
  }
  if ((fill.providerType !== undefined && fill.providerType !== identity.providerType)
    || (fill.providerInstanceId !== undefined && fill.providerInstanceId !== identity.providerInstanceId)
    || (fill.accountId !== undefined && fill.accountId !== identity.accountId)) {
    throw new TypeError("Binance trade history returned a fill outside the requested account scope")
  }
  return new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId,
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    market: fill.market,
    side: fill.side,
    price: fill.price,
    quantity: fill.quantity,
    quoteQuantity: fill.quoteQuantity,
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    commissions: fill.commissions,
    commissionStatus: fill.commissionStatus,
  })
}

async function readCurrentPrice({ broker, market }) {
  if (typeof broker.getPrices !== "function") {
    return null
  }
  const result = await broker.getPrices({ symbol: market.symbol })
  const amount = result?.data?.price?.amount ?? result?.data?.price
  if (result?.ok !== true || typeof amount !== "string") {
    return null
  }
  assertDecimalString({
    value: amount,
    field: "Binance current price",
  })
  if (compareDecimal({
    left: amount,
    right: "0",
  }) <= 0) {
    return null
  }
  return amount
}

function resolvePositionErrorCode({ error } = {}) {
  if (typeof error?.code === "string" && error.code.trim()) {
    return error.code
  }
  if (typeof error?.code === "number" && Number.isFinite(error.code)) {
    return String(error.code)
  }
  return "LEDGER_ACCOUNTING_UNAVAILABLE"
}

function createUnavailablePosition({ market, error } = {}) {
  return Object.freeze({
    symbol: market.symbol,
    baseAssetCode: market.baseAsset.code,
    quoteAssetCode: market.quoteAsset.code,
    accountingStatus: "unavailable",
    positionStatus: "unavailable",
    errorCode: resolvePositionErrorCode({ error }),
    quantity: null,
    averagePrice: null,
    invested: null,
    currentPrice: null,
    realizedProfitLoss: null,
    unrealizedProfitLoss: null,
    unrealizedProfitLossPercent: null,
    fees: Object.freeze([]),
    valuationStatus: "unavailable",
  })
}

function calculateUnrealizedProfitLossPercent({ summary, currentPrice, unrealizedProfitLoss } = {}) {
  if (!summary.hasActivePosition
    || currentPrice === null
    || unrealizedProfitLoss === null
    || compareDecimal({
      left: summary.remainingCostBasis,
      right: "0",
    }) === 0) {
    return null
  }
  return multiplyDecimal({
    left: divideDecimal({
      left: unrealizedProfitLoss,
      right: summary.remainingCostBasis,
      scale: 12,
      rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
    }),
    right: "100",
  })
}

async function createMarketPosition({ account, market, fills, broker } = {}) {
  try {
    const scopedFills = fills.map((fill) => scopeBrokerFill({
      fill,
      account,
    }))
    const summary = calculateMarketLedger({
      market,
      fills: scopedFills,
    })
    if (scopedFills.length === 0) {
      return null
    }
    let currentPrice = null
    try {
      currentPrice = await readCurrentPrice({
        broker,
        market,
      })
    } catch {
      currentPrice = null
    }
    let unrealizedProfitLoss = "0"
    if (summary.hasActivePosition) {
      unrealizedProfitLoss = currentPrice === null
        ? null
        : subtractDecimal({
          left: multiplyDecimal({
            left: currentPrice,
            right: summary.remainingQuantity,
          }),
          right: summary.remainingCostBasis,
        })
    }
    const unrealizedProfitLossPercent = calculateUnrealizedProfitLossPercent({
      summary,
      currentPrice,
      unrealizedProfitLoss,
    })
    return Object.freeze({
      symbol: market.symbol,
      baseAssetCode: market.baseAsset.code,
      quoteAssetCode: market.quoteAsset.code,
      accountingStatus: "available",
      positionStatus: summary.hasActivePosition ? "open" : "closed",
      errorCode: null,
      quantity: summary.hasActivePosition ? summary.remainingQuantity : "0",
      averagePrice: summary.averageEntryPrice,
      invested: summary.hasActivePosition ? summary.remainingCostBasis : "0",
      currentPrice,
      realizedProfitLoss: summary.realizedProfitLoss,
      unrealizedProfitLoss,
      unrealizedProfitLossPercent,
      fees: createFees(scopedFills),
      valuationStatus: currentPrice === null ? "unavailable" : "available",
    })
  } catch (error) {
    return createUnavailablePosition({
      market,
      error,
    })
  }
}

async function readMarketPosition({ account, broker, symbol, requestDelayMs, pageSize } = {}) {
  const metadata = account.getMarketMetadata({ symbol })
  const market = metadata?.market ?? metadata
  if (!(market instanceof Market) || market.symbol !== symbol) {
    return {
      marketQueried: false,
      historyPagesComplete: false,
      position: createUnavailablePosition({
        market: {
          symbol,
          baseAsset: { code: "—" },
          quoteAsset: { code: "—" },
        },
        error: Object.assign(new Error("Canonical market metadata is unavailable"), {
          code: "BINANCE_POSITION_MARKET_METADATA_UNAVAILABLE",
        }),
      }),
    }
  }
  const history = await fetchAccountTradeHistory({
    broker,
    markets: [market],
    startTime: HISTORY_START_TIME,
    limit: pageSize,
    requestDelayMs,
  })
  if (history.ok !== true) {
    return {
      marketQueried: true,
      historyPagesComplete: false,
      position: createUnavailablePosition({
        market,
        error: history.errors?.[0],
      }),
    }
  }
  return {
    marketQueried: true,
    historyPagesComplete: true,
    position: await createMarketPosition({
      account,
      market,
      fills: history.data.fills,
      broker,
    }),
  }
}

function createAccountPositionResult({
  account,
  positions,
  marketsQueried,
  marketHistoryPagesComplete,
  marketCount,
} = {}) {
  const unavailableCount = positions.filter((position) => position.accountingStatus === "unavailable").length
  let status = "available"
  if (unavailableCount > 0) {
    status = unavailableCount === marketCount ? "unavailable" : "partially_unavailable"
  }
  return Object.freeze({
    status,
    source: "BINANCE_SPOT_EXECUTIONS",
    providerInstanceId: account.providerIdentity.providerInstanceId,
    accountId: account.providerIdentity.accountId,
    environment: account.environment,
    historyStartTime: HISTORY_START_TIME,
    marketsQueried: Object.freeze(marketsQueried),
    marketHistoryPagesComplete,
    marketUniverseComplete: false,
    complete: false,
    observedAt: new Date().toISOString(),
    errorCode: status === "available" ? null : "BINANCE_POSITION_HISTORY_INCOMPLETE",
    positions: Object.freeze(positions),
  })
}

/**
 * Read execution-derived Binance Spot positions from the active Harvester broker.
 * Configured execution symbols are paginated independently; Binance's symbol-scoped
 * history cannot prove account-wide coverage of delisted or unconfigured markets.
 *
 * @param {object} options
 * @param {object} options.account - Active provider identity, symbols, broker and market metadata reader.
 * @param {number} [options.requestDelayMs=500] - Minimum delay between history requests, in milliseconds.
 * @param {number} [options.pageSize=1000] - Maximum fills requested per history page.
 * @param {(input: {durationMs: number}) => Promise<void>} [options.sleep] - Injectable delay used between symbols.
 * @returns {Promise<object>} Execution-derived positions and explicit history coverage metadata.
 */
function resolvePositionReadContext({ account } = {}) {
  const broker = account?.broker
  const symbols = account?.symbols
  if (typeof broker?.getFills !== "function"
    || !Array.isArray(symbols)
    || symbols.length === 0
    || typeof account?.getMarketMetadata !== "function"
    || !account?.providerIdentity) {
    return null
  }
  return {
    broker,
    symbols: [...new Set(symbols)],
  }
}

async function readConfiguredMarkets({
  account,
  broker,
  symbols,
  requestDelayMs,
  pageSize,
  sleep,
} = {}) {
  const positions = []
  const marketsQueried = []
  let marketHistoryPagesComplete = true
  for (const [index, symbol] of symbols.entries()) {
    if (index > 0 && requestDelayMs > 0) {
      await sleep({ durationMs: requestDelayMs })
    }
    const result = await readMarketPosition({
      account,
      broker,
      symbol,
      requestDelayMs,
      pageSize,
    })
    if (result.marketQueried) {
      marketsQueried.push(symbol)
    }
    marketHistoryPagesComplete = marketHistoryPagesComplete && result.historyPagesComplete
    if (result.position !== null) {
      positions.push(result.position)
    }
  }
  return {
    positions,
    marketsQueried,
    marketHistoryPagesComplete,
  }
}

/**
 * Read execution-derived Binance Spot positions from the active Harvester broker.
 * Configured execution symbols are paginated independently; Binance's symbol-scoped
 * history cannot prove account-wide coverage of delisted or unconfigured markets.
 *
 * @param {object} options
 * @param {object} options.account - Active provider identity, symbols, broker and market metadata reader.
 * @param {number} [options.requestDelayMs=500] - Minimum delay between history requests, in milliseconds.
 * @param {number} [options.pageSize=1000] - Maximum fills requested per history page.
 * @param {(input: {durationMs: number}) => Promise<void>} [options.sleep] - Injectable delay used between symbols.
 * @returns {Promise<object>} Execution-derived positions and explicit history coverage metadata.
 */
export async function getExchangeAccountPositions({
  account,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
  pageSize = DEFAULT_PAGE_SIZE,
  sleep = defaultSleep,
} = {}) {
  const context = resolvePositionReadContext({ account })
  if (context === null) {
    return unavailableResult({ account })
  }
  const marketResults = await readConfiguredMarkets({
    account,
    broker: context.broker,
    symbols: context.symbols,
    requestDelayMs,
    pageSize,
    sleep,
  })
  return createAccountPositionResult({
    account,
    ...marketResults,
    marketCount: context.symbols.length,
  })
}
