import { toResult } from "@coinzilla/utils"
import {
  MARKET_METADATA_REFRESH_ERROR_CODES,
  MarketMetadataRefreshError,
} from "./market-metadata-refresh-error.js"

export const MARKET_METADATA_FRESHNESS_MAX_AGE_MS = 30_000

function matchesActiveMarketIdentity({ refreshed, metadata, symbol } = {}) {
  return refreshed?.market?.id === metadata?.market?.id &&
    refreshed?.market?.symbol === symbol
}

function validateRefreshedMarketIdentity({ refreshed, metadata, symbol } = {}) {
  if (matchesActiveMarketIdentity({
    refreshed,
    metadata,
    symbol,
  })) {
    return refreshed
  }
  throw new MarketMetadataRefreshError({
    code: MARKET_METADATA_REFRESH_ERROR_CODES.MARKET_IDENTITY_MISMATCH,
    message: `Fresh exchange metadata does not match the active market ${symbol}`,
    context: {
      symbol,
      receivedSymbol: refreshed?.market?.symbol ?? null,
      receivedMarketId: refreshed?.market?.id ?? null,
    },
  })
}

async function retrieveValidatedMarketMetadata({
  symbol,
  pairConfig,
  metadata,
  getSymbolFilters,
  validateMarketMetadata,
} = {}) {
  let result
  try {
    result = await getSymbolFilters({ symbol })
  } catch (cause) {
    throw new MarketMetadataRefreshError({
      code: MARKET_METADATA_REFRESH_ERROR_CODES.EXCHANGE_FILTERS_UNAVAILABLE,
      message: `Unable to retrieve current Binance exchange filters for ${symbol}`,
      context: { symbol },
      cause,
      retryable: true,
    })
  }
  if (!result?.ok || !result.data) {
    throw new MarketMetadataRefreshError({
      code: MARKET_METADATA_REFRESH_ERROR_CODES.EXCHANGE_FILTERS_UNAVAILABLE,
      message: `Unable to retrieve current Binance exchange filters for ${symbol}`,
      context: { symbol },
      cause: result?.errors?.[0],
      retryable: true,
    })
  }

  const refreshed = validateMarketMetadata({
    symbol,
    pairConfig,
    marketMetadata: result.data,
  })
  return validateRefreshedMarketIdentity({
    refreshed,
    metadata,
    symbol,
  })
}

function readMetadataClock({ now, symbol } = {}) {
  const timestamp = now()
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new MarketMetadataRefreshError({
      code: MARKET_METADATA_REFRESH_ERROR_CODES.CLOCK_MOVED_BACKWARDS,
      message: "Market metadata freshness cannot be established from the local clock",
      context: { symbol },
    })
  }
  return timestamp
}

function createRefreshMarketMetadata({
  refreshedMarketMetadata,
  pendingRefreshBySymbol,
  getSymbolFilters,
  validateMarketMetadata,
  now,
} = {}) {
  return async function refreshMarketMetadata({
    symbol,
    pairConfig,
    metadata,
    force = false,
  } = {}) {
    const cachedMetadata = refreshedMarketMetadata.get(symbol)
    if (!force) {
      return toResult({
        data: cachedMetadata ?? metadata,
      })
    }

    const pendingRefresh = pendingRefreshBySymbol.get(symbol)
    if (pendingRefresh) {
      return pendingRefresh
    }

    const refresh = (async () => {
      try {
        const refreshed = await retrieveValidatedMarketMetadata({
          symbol,
          pairConfig,
          metadata,
          getSymbolFilters,
          validateMarketMetadata,
        })
        const metadataCapturedAt = readMetadataClock({
          now,
          symbol,
        })
        const metadataSnapshot = Object.freeze({
          ...refreshed,
          metadataCapturedAt,
          metadataVersion: refreshed.metadataVersion ?? null,
        })
        refreshedMarketMetadata.set(symbol, metadataSnapshot)
        return toResult({ data: metadataSnapshot })
      } catch (error) {
        return toResult({ error })
      } finally {
        pendingRefreshBySymbol.delete(symbol)
      }
    })()
    pendingRefreshBySymbol.set(symbol, refresh)
    return refresh
  }
}

/**
 * Return a validated exchange metadata snapshot only when its capture age is within the requested freshness bound.
 * Otherwise refresh the active symbol and return the refresh result.
 */

function createEnsureFreshMarketMetadata({
  getCurrentMarketMetadata,
  refreshMarketMetadata,
  now,
} = {}) {
  return async ({ symbol, pairConfig, metadata, maxAgeMs = MARKET_METADATA_FRESHNESS_MAX_AGE_MS } = {}) => {
    const currentMetadata = metadata ?? getCurrentMarketMetadata({ symbol })
    let currentTime
    try {
      currentTime = readMetadataClock({
        now,
        symbol,
      })
    } catch (error) {
      return toResult({ error })
    }
    const capturedAt = currentMetadata?.metadataCapturedAt
    if (Number.isSafeInteger(capturedAt) && capturedAt >= 0) {
      if (currentTime < capturedAt) {
        return toResult({
          error: new MarketMetadataRefreshError({
            code: MARKET_METADATA_REFRESH_ERROR_CODES.CLOCK_MOVED_BACKWARDS,
            message: "Market metadata capture time is ahead of the local clock",
            context: { symbol },
          }),
        })
      }
      if (Number.isSafeInteger(maxAgeMs) && maxAgeMs >= 0 && currentTime - capturedAt <= maxAgeMs) {
        return toResult({ data: currentMetadata })
      }
    }
    return refreshMarketMetadata({
      symbol,
      pairConfig,
      metadata: currentMetadata,
      force: true,
    })
  }
}

/**
 * Creates a process-local cache for validated exchange market filters.
 *
 * Startup metadata remains authoritative for the process lifetime. The broker
 * is queried again only after a definite exchange filter rejection explicitly
 * requests a forced refresh. Concurrent rejection signals for one symbol share
 * the same in-flight refresh.
 *
 * @param {object} options Cache dependencies.
 * @param {Function} options.getMarketMetadata Startup metadata lookup.
 * @param {Function} options.getSymbolFilters Current exchange-filter lookup.
 * @param {Function} options.validateMarketMetadata Market-readiness validator.
 * @returns {object} Cached metadata access and explicit refresh operations.
 */
export function createMarketMetadataCache({
  getMarketMetadata,
  getSymbolFilters,
  validateMarketMetadata,
  now = Date.now,
} = {}) {
  for (const [name, callback] of Object.entries({
    getMarketMetadata,
    getSymbolFilters,
    validateMarketMetadata,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }

  const refreshedMarketMetadata = new Map()
  const pendingRefreshBySymbol = new Map()
  const getCurrentMarketMetadata = ({ symbol } = {}) =>
    refreshedMarketMetadata.get(symbol) ?? getMarketMetadata({ symbol })
  const refreshMarketMetadata = createRefreshMarketMetadata({
    refreshedMarketMetadata,
    pendingRefreshBySymbol,
    getSymbolFilters,
    validateMarketMetadata,
    now,
  })
  const ensureFreshMarketMetadata = createEnsureFreshMarketMetadata({
    getCurrentMarketMetadata,
    refreshMarketMetadata,
    now,
  })

  return {
    refreshedMarketMetadata,
    getCurrentMarketMetadata,
    refreshMarketMetadata,
    ensureFreshMarketMetadata,
  }
}
