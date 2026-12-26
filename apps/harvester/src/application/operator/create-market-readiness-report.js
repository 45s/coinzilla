import { createMarketVolatilityCheck } from "./create-market-volatility-checks.js"
import { createDisabledMarketReport, createMarketRouteCheck, createMissingMarketPriceSnapshotCheck, createMarketPriceCheck, createMarketBookCheck, createMarketMetadataCheck, createMarketEngineSafetyCheck, createMarketDataHealthCheck } from "./create-market-stream-checks.js"


function freezeValue(value) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(freezeValue))
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).map(([key, entry]) => [key, freezeValue(entry)])
    return Object.freeze(Object.fromEntries(entries))
  }
  return value
}


function getBookRequired({ market, input, runtime } = {}) {
  if (runtime.tradingEnabled !== true) {
    return false
  }
  if (input.book?.required !== undefined) {
    return input.book.required === true
  }
  if (market.bookRequired !== undefined) {
    return market.bookRequired === true
  }
  return market.orderType === "LIMIT_MAKER"
}


function getMarketBlockers({ checks, engineBlockers, startupBoundary } = {}) {
  if (startupBoundary !== true) {
    return [...new Set(engineBlockers)]
  }
  const diagnosticBlockers = checks
    .filter((check) => check.status === "BLOCKED" && check.id !== "market.engine-safety" && check.id !== "market.data-health")
    .map((check) => check.code)
  return [...new Set([...engineBlockers, ...diagnosticBlockers])]
}


function createMarketReadinessChecks({ market, input, routeRequired, bookRequired, runtime, observedAt, engineBlockers } = {}) {
  return [
    createMarketRouteCheck({ market,
input,
routeRequired,
bookRequired,
runtime,
observedAt }),
    createMarketPriceCheck({ market,
input,
routeRequired,
runtime,
observedAt }),
    createMarketBookCheck({ market,
input,
routeRequired,
bookRequired,
runtime,
observedAt }),
    createMarketMetadataCheck({ market,
observedAt }),
    createMarketVolatilityCheck({ market,
input,
runtime,
observedAt }),
    createMarketEngineSafetyCheck({ market,
engineBlockers,
observedAt }),
  ]
}


function getMarketReadinessWarnings({ input } = {}) {
  if (input.unownedOrderObserved === true && input.externalOrdersPolicy === "IGNORE") {
    return ["EXTERNAL_ORDERS_IGNORED_BY_POLICY"]
  }
  return []
}


function resolveMarketReadinessState({ runtime, blockers } = {}) {
  if (runtime.tradingEnabled !== true) {
    return "OBSERVATION_ONLY"
  }
  return blockers.length > 0 ? "BLOCKED" : "READY"
}


function createMarketEngineBlockers({ market, runtime } = {}) {
  const blockers = Array.isArray(market.blockers) ? [...market.blockers] : []
  const userDataNotReady = runtime.tradingEnabled === true &&
    runtime.userData?.ready !== true &&
    runtime.startupBoundary !== true
  if (userDataNotReady && !blockers.includes("USER_DATA_NOT_READY")) {
    blockers.push("USER_DATA_NOT_READY")
  }
  return blockers
}


function resolveEffectiveMarketReadiness({ readiness, accountReadiness } = {}) {
  if (
    readiness === "BLOCKED" ||
    (accountReadiness?.status === "BLOCKED" && accountReadiness.blocksTrading === true)
  ) {
    return "BLOCKED"
  }
  if (accountReadiness?.status === "WARNING") {
    return "DEGRADED"
  }
  return readiness
}


function createMarketReadiness({ market, input = {}, runtime, observedAt, accountReadiness } = {}) {
  if (market.enabled === false) {
    return freezeValue(createDisabledMarketReport({ market,
observedAt }))
  }
  const routeRequired = input.route?.required !== false
  const bookRequired = getBookRequired({ market,
input,
runtime })
  const engineBlockers = createMarketEngineBlockers({ market,
runtime })
  const checks = createMarketReadinessChecks({
    market,
    input,
    routeRequired,
    bookRequired,
    runtime,
    observedAt,
    engineBlockers,
  })
  checks.push(createMarketDataHealthCheck({
    checks,
    routeRequired,
    runtime,
    observedAt,
  }))
  const blockers = getMarketBlockers({
    checks,
    engineBlockers,
    startupBoundary: runtime.startupBoundary,
  })
  const warnings = getMarketReadinessWarnings({ input })
  const readiness = resolveMarketReadinessState({ runtime,
blockers })
  return freezeValue({
    symbol: market.symbol,
    enabled: true,
    readiness,
    effectiveReadiness: resolveEffectiveMarketReadiness({ readiness,
accountReadiness }),
    accountReadiness,
    blockers,
    warnings,
    checks,
  })
}


function createMissingMarketSnapshot({ symbol } = {}) {
  return {
    symbol,
    enabled: true,
    marketMetadataReady: false,
    priceFresh: false,
    priceTimestamp: null,
    bookFresh: false,
    bookTimestamp: null,
    blockers: ["MARKET_SNAPSHOT_UNAVAILABLE"],
  }
}



export function createMarketReports({ markets, readinessInputs, runtime, observedAt, accountReadiness } = {}) {
  const marketSnapshots = Array.isArray(markets) ? [...markets] : []
  const marketInputs = readinessInputs.markets ?? {}
  const configuration = readinessInputs.configuration ?? {}
  let requiredSymbols = configuration.enabledMarkets ?? []
  if (configuration.marketSnapshotRequired === false) {
    requiredSymbols = []
  } else if (Array.isArray(configuration.conservativeMarkets)) {
    requiredSymbols = configuration.conservativeMarkets
  }
  const reportedSymbols = new Set(marketSnapshots.map((market) => market.symbol))
  for (const symbol of requiredSymbols) {
    if (typeof symbol === "string" && !reportedSymbols.has(symbol)) {
      marketSnapshots.push(createMissingMarketSnapshot({ symbol }))
    }
  }
  return marketSnapshots.map((market) => createMarketReadiness({
    market,
    input: marketInputs[market.symbol] ?? {},
    runtime,
    observedAt,
    accountReadiness,
  }))
}
