import { resolveMarketDataSourceIdentity } from "./market-data-source-identity.js"

function assertConfiguredMarketDataSourceIdentity({
  symbol,
  sourceIdentity,
  configuredIdentity,
}) {
  if (!configuredIdentity) {
    return
  }
  if (
    !sourceIdentity ||
    sourceIdentity.accountId !== configuredIdentity.accountId ||
    sourceIdentity.environment !== configuredIdentity.environment
  ) {
    throw new Error(`Market-data source identity for ${symbol} does not match its configured account/environment`)
  }
}

function resolveExpectedMarketDataIdentity({ context, symbol, configuredIdentity }) {
  return {
    expectedProviderInstanceId: configuredIdentity?.providerInstanceId
      ?? context.marketDataSources?.[symbol]
      ?? context.providerInstanceId,
    expectedProviderType: configuredIdentity?.providerType
      ?? context.marketDataProviderTypes?.[symbol]
      ?? context.brokerName,
    expectedAccountId: configuredIdentity?.accountId,
    expectedEnvironment: configuredIdentity?.environment ?? context.marketDataEnvironment,
  }
}

function resolveMarketDataBrokerInstance({
    context,
    symbol,
  }) {
  if (typeof context.getMarketDataBroker === "function") {
    return context.getMarketDataBroker({ symbol })
  }
  return context.broker
}

export function resolveMarketDataBroker({
      context,
      symbol,
    }) {
  const broker = resolveMarketDataBrokerInstance({
    context,
    symbol,
  })
  if (!broker || typeof broker !== "object") {
    throw new TypeError(`No market-data broker is available for ${symbol}`)
  }
  const configuredIdentity = context.marketDataProviderIdentities?.[symbol]
  const expectedIdentity = resolveExpectedMarketDataIdentity({
    context,
    symbol,
    configuredIdentity,
  })
  const sourceIdentity = resolveMarketDataSourceIdentity({
    broker,
    ...expectedIdentity,
  })
  assertConfiguredMarketDataSourceIdentity({
    symbol,
    sourceIdentity,
    configuredIdentity,
  })
  return {
    broker,
    sourceIdentity,
  }
}

export function getMarketDataRouteIdentity({
    context,
    symbol,
    resolvedSource,
  }) {
  return {
    providerInstanceId: resolvedSource?.sourceIdentity?.providerInstanceId
      ?? context.marketDataSources?.[symbol]
      ?? context.providerInstanceId,
    brokerName: resolvedSource?.sourceIdentity?.providerType
      ?? context.marketDataProviderTypes?.[symbol]
      ?? context.brokerName,
  }
}
