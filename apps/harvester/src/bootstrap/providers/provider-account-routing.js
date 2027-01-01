import { resolveMarketDataSymbolsByProvider } from "./resolve-market-data-symbols-by-provider.js"
import { resolveExecutionRoutesByProvider, resolveExecutionSymbolsByProvider } from "./resolve-execution-symbols-by-provider.js"

/**
 * Build the unique market-data provider lookup from the validated provider route map.
 *
 * @param {{marketDataSymbolsByProvider: Map<string, string[]>}} input
 * @returns {Map<string, string>} Symbol to provider instance ID.
 */
export function createMarketDataProviderBySymbol({ marketDataSymbolsByProvider }) {
  const providerBySymbol = new Map()
  for (const [providerInstanceId, symbols] of marketDataSymbolsByProvider) {
    for (const symbol of symbols) {
      if (providerBySymbol.has(symbol)) {
        throw new TypeError(`Market-data symbol ${symbol} has more than one configured source`)
      }
      providerBySymbol.set(symbol, providerInstanceId)
    }
  }
  return providerBySymbol
}

/**
 * Ensure execution and market-data providers for each symbol use the same environment.
 *
 * @param {{providers: object[], executionSymbolsByProvider: Map<string, string[]>, marketDataProviderBySymbol: Map<string, string>}} input
 * @returns {void}
 */
export function assertExecutionAndMarketDataEnvironments({
  providers,
  executionSymbolsByProvider,
  marketDataProviderBySymbol,
}) {
  const providerById = new Map(providers.map((provider) => [provider.providerInstanceId, provider]))
  for (const [executionProviderId, symbols] of executionSymbolsByProvider) {
    const executionProvider = providerById.get(executionProviderId)
    for (const symbol of symbols) {
      const sourceProviderId = marketDataProviderBySymbol.get(symbol)
      const sourceProvider = providerById.get(sourceProviderId)
      if (!sourceProvider) {
        throw new TypeError(`Market-data route for ${symbol} references an unknown source provider`)
      }
      if (executionProvider.environment !== sourceProvider.environment) {
        throw new TypeError(
          `Execution and market-data providers for ${symbol} must use the same trading environment`,
        )
      }
    }
  }
}

export function createRequiredCapabilitiesByProvider({
  providers,
  executionSymbolsByProvider,
  marketDataSymbolsByProvider,
}) {
  const accountCapabilities = [
    "READ_ACCOUNT_SNAPSHOT",
    "READ_OPEN_ORDERS",
    "READ_CANONICAL_ORDER",
    "READ_CANONICAL_ORDER_HISTORY",
    "READ_FILLS",
    "READ_SYMBOL_FILTERS",
    "SUBSCRIBE_USER_DATA",
    "RECOVER_USER_DATA_SESSION",
  ]
  const executionCapabilities = ["PLACE_LIMIT_ORDER", "CANCEL_ORDER"]
  const marketDataCapabilities = [
    "READ_MARKET_PRICE",
    "READ_CANDLES",
    "SUBSCRIBE_MARKET_PRICES",
    "SUBSCRIBE_CANDLES",
    "SUBSCRIBE_BOOK_TICKER",
  ]
  return new Map(providers.map(({ providerInstanceId }) => {
    const required = new Set(accountCapabilities)
    if ((executionSymbolsByProvider.get(providerInstanceId) ?? []).length > 0) {
      for (const capability of executionCapabilities) {
        required.add(capability)
      }
    }
    if ((marketDataSymbolsByProvider.get(providerInstanceId) ?? []).length > 0) {
      for (const capability of marketDataCapabilities) {
        required.add(capability)
      }
    }
    return [providerInstanceId, Object.freeze([...required])]
  }))
}

export function createMarketDataBrokerResolver({
  providerBrokers,
  marketDataProviderBySymbol,
}) {
  return ({ symbol } = {}) => {
    const providerInstanceId = marketDataProviderBySymbol.get(symbol)
    if (!providerInstanceId) {
      const error = new Error(`No explicit market-data source is configured for ${symbol}`)
      error.code = "HARVESTER_MARKET_DATA_ROUTE_MISSING"
      throw error
    }
    const broker = providerBrokers.get(providerInstanceId)
    if (!broker) {
      const error = new Error(
        `Configured market-data source provider ${providerInstanceId} is unavailable for ${symbol}`,
      )
      error.code = "HARVESTER_MARKET_DATA_PROVIDER_UNAVAILABLE"
      throw error
    }
    return broker
  }
}

function createMarketDataProviderMetadata({
  executionSymbols,
  providers,
  marketDataProviderBySymbol,
}) {
  const providerById = new Map(providers.map((provider) => [
    provider.providerInstanceId,
    provider,
  ]))
  const marketDataSources = {}
  const marketDataProviderTypes = {}
  const marketDataProviderIdentities = {}
  for (const symbol of executionSymbols) {
    const providerInstanceId = marketDataProviderBySymbol.get(symbol)
    const sourceProvider = providerById.get(providerInstanceId)
    if (!sourceProvider) {
      throw new TypeError(`Market-data route for ${symbol} references an unknown source provider`)
    }
    marketDataSources[symbol] = providerInstanceId
    marketDataProviderTypes[symbol] = sourceProvider.providerType
    marketDataProviderIdentities[symbol] = Object.freeze({
      providerInstanceId: sourceProvider.providerInstanceId,
      providerType: sourceProvider.providerType,
      accountId: sourceProvider.accountId,
      environment: sourceProvider.environment,
    })
  }
  const sourceProviderIds = [...new Set(Object.values(marketDataSources).filter(Boolean))]
  return Object.freeze({
    marketDataSources: Object.freeze(marketDataSources),
    marketDataProviderTypes: Object.freeze(marketDataProviderTypes),
    marketDataProviderIdentities: Object.freeze(marketDataProviderIdentities),
    marketDataProviderInstanceId: sourceProviderIds.length === 1 ? sourceProviderIds[0] : null,
  })
}

function getProviderExecutionRoutes({ appConfig, providers, providerInstanceId }) {
  return resolveExecutionRoutesByProvider({
    appConfig,
    providers,
  })
    .get(providerInstanceId) ?? []
}

export function createProviderAccountExecutionInput({
  provider,
  providers,
  appConfig,
  executionSymbolsByProvider,
  marketDataProviderBySymbol,
}) {
  const executionSymbols = executionSymbolsByProvider.get(provider.providerInstanceId) ?? []
  const executionRoutes = getProviderExecutionRoutes({
    appConfig,
    providers,
    providerInstanceId: provider.providerInstanceId,
  })
  const marketDataProviderMetadata = createMarketDataProviderMetadata({
    executionSymbols,
    providers,
    marketDataProviderBySymbol,
  })
  return {
    executionSymbols: Object.freeze([...executionSymbols]),
    executionRoutes: Object.freeze([...executionRoutes]),
    marketDataSymbols: Object.freeze([...executionSymbols]),
    ...marketDataProviderMetadata,
  }
}

export function resolveProviderAccountRouting({ appConfig, providers }) {
  const executionSymbolsByProvider = resolveExecutionSymbolsByProvider({
    appConfig,
    providers,
  })
  const marketDataSymbolsByProvider = resolveMarketDataSymbolsByProvider({
    appConfig,
    providers,
  })
  const marketDataProviderBySymbol = createMarketDataProviderBySymbol({
    marketDataSymbolsByProvider,
  })
  assertExecutionAndMarketDataEnvironments({
    providers,
    executionSymbolsByProvider,
    marketDataProviderBySymbol,
  })
  return {
    executionSymbolsByProvider,
    marketDataSymbolsByProvider,
    marketDataProviderBySymbol,
  }
}
