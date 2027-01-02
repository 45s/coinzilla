import { AccountHistorySynchronizationError } from "./account-history-synchronization-error.js"

function createMarketCatalogError({ message, code, cause, context } = {}) {
  return new AccountHistorySynchronizationError({
    message,
    code,
    cause,
    context,
  })
}

function resolveCatalogFailureCause({ errors } = {}) {
  if (errors.length === 1) {
    return errors[0]
  }
  if (errors.length > 1) {
    return new AggregateError(errors, "Broker market catalog request failed")
  }
  return undefined
}

async function readBrokerMarketCatalog({ broker } = {}) {
  try {
    return await broker.getExchangeMarkets()
  } catch (cause) {
    throw createMarketCatalogError({
      message: "The broker market catalog could not be read.",
      code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE",
      cause,
    })
  }
}

function validateMarketCatalog({ markets } = {}) {
  if (!Array.isArray(markets) || markets.length === 0) {
    throw createMarketCatalogError({
      message: "The broker returned no markets; account history cannot be enumerated safely.",
      code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID",
      context: {
        marketCount: Array.isArray(markets) ? markets.length : -1,
      },
    })
  }
  const bySymbol = new Map()
  for (const market of markets) {
    const symbol = market?.symbol
    if (typeof symbol !== "string" || symbol.length === 0 || symbol.trim() !== symbol) {
      throw createMarketCatalogError({
        message: "The broker market catalog contains an invalid market identity.",
        code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID",
      })
    }
    if (bySymbol.has(symbol)) {
      throw createMarketCatalogError({
        message: "The broker market catalog contains duplicate market symbols.",
        code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID",
        context: {
          duplicateSymbol: symbol,
        },
      })
    }
    bySymbol.set(symbol, market)
  }
  const symbols = [...bySymbol.keys()].sort()
  return Object.freeze({
    symbols: Object.freeze(symbols),
    getMarketMetadata: ({ symbol } = {}) => {
      const market = bySymbol.get(symbol)
      return market === undefined ? undefined : Object.freeze({ market })
    },
  })
}

/**
 * Resolve the current provider market catalog for account-wide history scans.
 * The catalog is not evidence of delisted-market or lifetime-history coverage.
 */
export async function resolveBrokerMarketUniverse({ broker } = {}) {
  if (typeof broker?.getExchangeMarkets !== "function") {
    throw createMarketCatalogError({
      message: "The broker does not expose a market catalog; account history cannot be enumerated safely.",
      code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE",
    })
  }
  const result = await readBrokerMarketCatalog({ broker })
  if (result?.ok !== true || !Array.isArray(result.data)) {
    const errors = Array.isArray(result?.errors) ? result.errors : []
    throw createMarketCatalogError({
      message: "The broker market catalog could not be read.",
      code: "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE",
      cause: resolveCatalogFailureCause({ errors }),
    })
  }
  return validateMarketCatalog({
    markets: result.data,
  })
}
