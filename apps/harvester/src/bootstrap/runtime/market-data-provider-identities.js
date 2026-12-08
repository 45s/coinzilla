export function resolveHarvesterRuntimeMarketDataMetadata({ startup }) {
  const executionSymbols = Object.freeze([...(startup.executionSymbols ?? Object.keys(startup.pairs))])
  const marketDataProviderIdentities = Object.freeze({ ...(startup.marketDataProviderIdentities ?? {}) })
  const marketDataSources = Object.freeze({
    ...(startup.marketDataSources ?? Object.fromEntries(
      Object.entries(marketDataProviderIdentities).map(([symbol, source]) => [
        symbol,
        source.providerInstanceId,
      ]),
    )),
  })
  const marketDataProviderTypes = Object.freeze({
    ...(startup.marketDataProviderTypes ?? Object.fromEntries(
      Object.entries(marketDataProviderIdentities).map(([symbol, source]) => [
        symbol,
        source.providerType,
      ]),
    )),
  })
  const sourceProviderIds = [...new Set(Object.values(marketDataSources).filter(Boolean))]
  return {
    executionSymbols,
    marketDataProviderIdentities,
    marketDataSources,
    marketDataProviderTypes,
    marketDataProviderInstanceId: startup.marketDataProviderInstanceId
      ?? (sourceProviderIds.length === 1 ? sourceProviderIds[0] : null),
  }
}

export function ensureHarvesterMarketDataProviderIdentities({ startup, portfolio }) {
  if (startup.marketDataProviderIdentities) {
    return
  }
  if (typeof startup.getMarketDataBroker === "function") {
    throw new TypeError("Multi-provider market-data routing requires an explicit source identity for every execution market")
  }
  startup.marketDataProviderIdentities = Object.freeze(Object.fromEntries(
    Object.keys(startup.pairs).map((symbol) => [symbol, Object.freeze({
      ...portfolio.accountRuntime.identity,
      environment: startup.tradingMode,
    })]),
  ))
}
