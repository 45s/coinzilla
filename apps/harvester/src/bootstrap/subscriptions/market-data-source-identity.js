import {
  MarketDataRoutingError,
  MARKET_DATA_ROUTING_ERROR_CODES,
} from "./market-data-routing-error.js"

function resolveMarketDataIdentityField({
  value,
  expectedValue,
  field,
  allowedValues,
}) {
  const resolved = value ?? expectedValue
  if (typeof resolved !== "string" || !resolved.trim()) {
    throw new TypeError(`Market-data broker must expose a ${field}`)
  }
  if (expectedValue !== undefined && expectedValue !== null && resolved !== expectedValue) {
    throw new Error(`Market-data route expected ${field} ${expectedValue}, received ${resolved}`)
  }
  if (allowedValues && !allowedValues.includes(resolved)) {
    throw new TypeError("Market-data broker must expose a LIVE or TESTNET environment")
  }
  return resolved
}

function assertExpectedAccountIdentity({ accountId, expectedAccountId, symbol }) {
  if (
    expectedAccountId !== undefined &&
    expectedAccountId !== null &&
    accountId !== expectedAccountId
  ) {
    throw new MarketDataRoutingError({
      code: MARKET_DATA_ROUTING_ERROR_CODES.SOURCE_IDENTITY_MISMATCH,
      message: "Market-data route account identity does not match the selected provider",
      symbol: symbol ?? "UNKNOWN",
      context: {
        expectedAccountId,
        receivedAccountId: accountId,
      },
    })
  }
}


export function resolveMarketDataSourceIdentity({
  broker,
  expectedProviderInstanceId,
  expectedProviderType,
  expectedAccountId,
  expectedEnvironment,
  symbol,
}) {
  const hasExpectedIdentity = [
    expectedProviderInstanceId,
    expectedProviderType,
    expectedAccountId,
    expectedEnvironment,
  ].some((value) => value !== undefined && value !== null)
  const hasBrokerIdentity = [
    broker.providerInstanceId,
    broker.providerType,
    broker.accountId,
    broker.environment,
  ].some((value) => value !== undefined && value !== null)
  if (!hasExpectedIdentity && !hasBrokerIdentity) {
    return undefined
  }
  const providerInstanceId = resolveMarketDataIdentityField({
    value: broker.providerInstanceId,
    expectedValue: expectedProviderInstanceId,
    field: "providerInstanceId",
  })
  const providerType = resolveMarketDataIdentityField({
    value: broker.providerType,
    expectedValue: expectedProviderType,
    field: "providerType",
  })
  const environment = resolveMarketDataIdentityField({
    value: broker.environment,
    expectedValue: expectedEnvironment,
    field: "environment",
    allowedValues: ["live", "testnet"],
  })
  const accountId = broker.accountId ?? expectedAccountId ?? null
  if (accountId !== null && (typeof accountId !== "string" || !accountId.trim())) {
    throw new TypeError("Market-data broker accountId must be a non-empty string or null")
  }
  assertExpectedAccountIdentity({
    accountId,
    expectedAccountId,
    symbol,
  })
  return Object.freeze({
    providerInstanceId,
    providerType,
    accountId,
    environment,
  })
}

export function attachMarketDataSourceIdentity({ event, sourceIdentity }) {
  if (!sourceIdentity) {
    return event
  }
  for (const field of ["providerInstanceId", "providerType", "accountId", "environment"]) {
    if (event[field] !== undefined && event[field] !== sourceIdentity[field]) {
      throw new Error(`Market-data event ${field} does not match its subscribed provider source`)
    }
  }
  return Object.freeze({
    ...event,
    ...sourceIdentity,
  })
}
