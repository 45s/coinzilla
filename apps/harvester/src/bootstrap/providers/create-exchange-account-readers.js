import { getExchangeAccountPositions } from "../../ledger/use-cases/get-exchange-account-positions.js"

const POSITIONS_CACHE_TTL_MS = 30_000

function createBinancePositionReader({ accountRuntime } = {}) {
  let cachedResult = null
  let cacheExpiresAt = 0
  let pendingRead = null
  const account = {
    providerIdentity: {
      providerType: accountRuntime.providerType,
      providerInstanceId: accountRuntime.providerInstanceId,
      accountId: accountRuntime.accountId,
    },
    providerInstanceId: accountRuntime.providerInstanceId,
    accountId: accountRuntime.accountId,
    environment: accountRuntime.tradingMode ?? accountRuntime.environment,
    symbols: accountRuntime.executionSymbols ?? [],
    broker: accountRuntime.getBrokerHistoryReader?.(),
    getMarketMetadata: accountRuntime.getMarketMetadata,
  }
  return async ({ forceRefresh = false } = {}) => {
    if (!forceRefresh && cachedResult && Date.now() < cacheExpiresAt) {
      return cachedResult
    }
    if (pendingRead) {
      return pendingRead
    }
    pendingRead = getExchangeAccountPositions({ account }).then((result) => {
      if (result.status !== "unavailable") {
        cachedResult = result
        cacheExpiresAt = Date.now() + POSITIONS_CACHE_TTL_MS
      }
      return result
    }).finally(() => {
      pendingRead = null
    })
    return pendingRead
  }
}

export function createExchangeAccountReaders({ runtime } = {}) {
  const runtimes = Array.isArray(runtime?.accountRuntimes)
    ? runtime.accountRuntimes
    : [runtime]
  return Object.freeze(runtimes.flatMap((accountRuntime) => {
    if (
      typeof accountRuntime?.getExchangeAccountSnapshot !== "function" ||
      typeof accountRuntime?.getExchangeOpenOrders !== "function"
    ) {
      return []
    }
    return [Object.freeze({
      providerInstanceId: accountRuntime.providerInstanceId,
      providerType: accountRuntime.providerType,
      accountId: accountRuntime.accountId,
      environment: accountRuntime.tradingMode ?? accountRuntime.environment,
      connected: accountRuntime.connected === true,
      readAccountSnapshot: () => accountRuntime.getExchangeAccountSnapshot(),
      readOpenOrders: () => accountRuntime.getExchangeOpenOrders(),
      ...(accountRuntime.providerType.toLowerCase() === "binance" ? {
        readPositions: createBinancePositionReader({ accountRuntime }),
      } : {}),
    })]
  }))
}

export function createExchangeAccountUpdateSubscription({ runtime } = {}) {
  const runtimes = Array.isArray(runtime?.accountRuntimes)
    ? runtime.accountRuntimes
    : [runtime]
  return (listener) => {
    const unsubscribe = []
    try {
      for (const accountRuntime of runtimes) {
        if (typeof accountRuntime?.subscribeExchangeAccountUpdates === "function") {
          unsubscribe.push(accountRuntime.subscribeExchangeAccountUpdates(listener))
        }
      }
    } catch (error) {
      for (const dispose of unsubscribe.reverse()) {
        if (typeof dispose === "function") {
          dispose()
        }
      }
      throw error
    }
    return () => {
      for (const dispose of unsubscribe.reverse()) {
        if (typeof dispose === "function") {
          dispose()
        }
      }
    }
  }
}
