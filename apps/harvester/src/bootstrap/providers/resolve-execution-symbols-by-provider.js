import { SystemCustomError } from "@coinzilla/utils"
import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import { BROKER_IDS } from "../../shared/domain/broker-identifiers.js"
import { PROVIDER_TYPES } from "./provider-types.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { ReadonlyMap } from "./readonly-map.js"

export const EXECUTION_ROUTING_ERROR_CODES = Object.freeze({
  PROVIDERS_REQUIRED: "HARVESTER_EXECUTION_ROUTING_PROVIDERS_REQUIRED",
  PROVIDER_IDENTITIES_INVALID: "HARVESTER_EXECUTION_ROUTING_PROVIDER_IDENTITIES_INVALID",
  STRATEGY_PAIR_MAP_INVALID: "HARVESTER_EXECUTION_ROUTING_STRATEGY_PAIR_MAP_INVALID",
  ROUTE_SHAPE_INVALID: "HARVESTER_EXECUTION_ROUTING_ROUTE_SHAPE_INVALID",
  STRATEGY_UNSUPPORTED: "HARVESTER_EXECUTION_ROUTING_STRATEGY_UNSUPPORTED",
  STRATEGY_DISABLED: "HARVESTER_EXECUTION_ROUTING_STRATEGY_DISABLED",
  MARKET_UNCONFIGURED: "HARVESTER_EXECUTION_ROUTING_MARKET_UNCONFIGURED",
  MARKET_DISABLED: "HARVESTER_EXECUTION_ROUTING_MARKET_DISABLED",
  ROUTE_DUPLICATE: "HARVESTER_EXECUTION_ROUTING_ROUTE_DUPLICATE",
  PROVIDER_INSTANCE_NOT_FOUND: "HARVESTER_EXECUTION_ROUTING_PROVIDER_INSTANCE_NOT_FOUND",
  ENVIRONMENT_MISMATCH: "HARVESTER_EXECUTION_ROUTING_ENVIRONMENT_MISMATCH",
  BROKER_MISMATCH: "HARVESTER_EXECUTION_ROUTING_BROKER_MISMATCH",
  CONFIG_INVALID: "HARVESTER_EXECUTION_ROUTING_CONFIG_INVALID",
  MARKET_ROUTE_MISSING: "HARVESTER_EXECUTION_ROUTING_MARKET_ROUTE_MISSING",
  MARKET_BROKER_REQUIRED: "HARVESTER_EXECUTION_ROUTING_MARKET_BROKER_REQUIRED",
  BROKER_PROVIDER_NOT_FOUND: "HARVESTER_EXECUTION_ROUTING_BROKER_PROVIDER_NOT_FOUND",
  BROKER_PROVIDER_AMBIGUOUS: "HARVESTER_EXECUTION_ROUTING_BROKER_PROVIDER_AMBIGUOUS",
  PROVIDER_HAS_NO_ROUTES: "HARVESTER_EXECUTION_ROUTING_PROVIDER_HAS_NO_ROUTES",
})

export class ExecutionRoutingError extends SystemCustomError {
  constructor(...args) {
    const [message, options = {}] = args
    super(message, options)
  }
}

function createExecutionRoutingError({ message, code, context = {} }) {
  return new ExecutionRoutingError(message, {
    code,
    context,
  })
}

const EXECUTABLE_STRATEGY_IDS = new Set([
  StrategyId.COIN_GRABBER,
  StrategyId.LEGACY_POSITION_REDUCER,
  StrategyId.GRID,
])
const VALID_PROVIDER_ENVIRONMENTS = new Set([TRADING_ENVIRONMENTS.TESTNET, TRADING_ENVIRONMENTS.LIVE])

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function assertProviderInstances(providers) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw createExecutionRoutingError({
      message: "Execution routing requires at least one configured provider instance",
      code: EXECUTION_ROUTING_ERROR_CODES.PROVIDERS_REQUIRED,
      context: { field: "providers" },
    })
  }
  const providerById = new Map()
  for (const provider of providers) {
    const id = provider?.providerInstanceId
    if (
      typeof id !== "string" ||
      !id.trim() ||
      typeof provider?.providerType !== "string" ||
      !provider.providerType.trim() ||
      providerById.has(id) ||
      !VALID_PROVIDER_ENVIRONMENTS.has(provider.environment)
    ) {
      throw createExecutionRoutingError({
        message: "Execution routing requires unique configured provider instance IDs and explicit environments",
        code: EXECUTION_ROUTING_ERROR_CODES.PROVIDER_IDENTITIES_INVALID,
        context: {
          field: "providerInstances",
          providerInstanceId: typeof id === "string" ? id : null,
        },
      })
    }
    providerById.set(id, provider)
  }
  return providerById
}

function getStrategyPairs({
  appConfig,
  strategyId = StrategyId.COIN_GRABBER,
  allowMissing = false,
} = {}) {
  const pairs = appConfig?.strategies?.[strategyId]?.pairs
  if (allowMissing && pairs === undefined) {
    return {}
  }
  if (!isRecord(pairs)) {
    throw createExecutionRoutingError({
      message: `Execution routing requires the configured ${strategyId} pair map`,
      code: EXECUTION_ROUTING_ERROR_CODES.STRATEGY_PAIR_MAP_INVALID,
      context: { strategyId },
    })
  }
  return pairs
}

function isStrategyEnabled({
  appConfig,
  strategyId,
}) {
  const strategy = appConfig?.strategies?.[strategyId]
  if (!isRecord(strategy)) {
    return false
  }
  if ([StrategyId.LEGACY_POSITION_REDUCER, StrategyId.GRID].includes(strategyId)) {
    return strategy.enabled === true
  }
  return strategy.enabled !== false
}

function getEnabledStrategyPairs({ appConfig, allowMissingLegacyCg = false } = {}) {
  const pairsByStrategy = new Map()
  for (const strategyId of EXECUTABLE_STRATEGY_IDS) {
    if (!isStrategyEnabled({
      appConfig,
      strategyId,
    })) {
      continue
    }
    pairsByStrategy.set(strategyId, getStrategyPairs({
      appConfig,
      strategyId,
      allowMissing: allowMissingLegacyCg && strategyId === StrategyId.COIN_GRABBER,
    }))
  }
  return pairsByStrategy
}

function assertRouteShape({ route,
  index }) {
  const allowedKeys = new Set(["strategyId", "symbol", "providerInstanceId"])
  if (
    !isRecord(route) ||
    Object.keys(route).some((key) => !allowedKeys.has(key)) ||
    typeof route.strategyId !== "string" ||
    !route.strategyId.trim() ||
    typeof route.symbol !== "string" ||
    !route.symbol.trim() ||
    typeof route.providerInstanceId !== "string" ||
    !route.providerInstanceId.trim()
  ) {
    throw createExecutionRoutingError({
      message: `executionRouting.routes[${index}] must contain only strategyId, symbol, and providerInstanceId`,
      code: EXECUTION_ROUTING_ERROR_CODES.ROUTE_SHAPE_INVALID,
      context: { routeIndex: index },
    })
  }
}

function createRouteKey({ strategyId,
  symbol }) {
  return JSON.stringify([strategyId, symbol])
}

function assertMarketExecutionProviderSelection({ pair, provider, symbol }) {
  const pairEnvironment = pair.tradingEnvironment
  if (
    pairEnvironment &&
    pairEnvironment !== TRADING_ENVIRONMENTS.BOTH &&
    pairEnvironment !== provider.environment
  ) {
    throw createExecutionRoutingError({
      message: `Execution route for ${symbol} uses ${provider.environment},` +
        ` but the market is configured for ${pairEnvironment}`,
      code: EXECUTION_ROUTING_ERROR_CODES.ENVIRONMENT_MISMATCH,
      context: {
        symbol,
        providerInstanceId: provider.providerInstanceId,
        providerEnvironment: provider.environment,
        marketEnvironment: typeof pairEnvironment === "string" ? pairEnvironment : null,
      },
    })
  }
  if (pair.broker !== undefined && !matchesMarketBroker({
    selectedBroker: pair.broker,
    providerType: provider.providerType,
  })) {
    throw createExecutionRoutingError({
      message: `Execution route for ${symbol} conflicts with selected broker ${pair.broker}`,
      code: EXECUTION_ROUTING_ERROR_CODES.BROKER_MISMATCH,
      context: {
        symbol,
        selectedBroker: typeof pair.broker === "string" ? pair.broker : null,
        providerType: provider.providerType,
      },
    })
  }
}

function assertConfiguredRouteStrategy({ route, normalizedRoute, index, appConfig }) {
  if (!EXECUTABLE_STRATEGY_IDS.has(normalizedRoute.strategyId)) {
    throw createExecutionRoutingError({
      message: `Execution routing contains unsupported strategy ${route.strategyId}`,
      code: EXECUTION_ROUTING_ERROR_CODES.STRATEGY_UNSUPPORTED,
      context: {
        strategyId: route.strategyId,
        routeIndex: index,
      },
    })
  }
  if (!isStrategyEnabled({
    appConfig,
    strategyId: normalizedRoute.strategyId,
  })) {
    throw createExecutionRoutingError({
      message: `Execution route references disabled strategy ${route.strategyId}`,
      code: EXECUTION_ROUTING_ERROR_CODES.STRATEGY_DISABLED,
      context: {
        strategyId: normalizedRoute.strategyId,
        routeIndex: index,
      },
    })
  }
}

function resolveConfiguredRouteMarket({ route, index, pairsByStrategy, appConfig }) {
  assertRouteShape({
    route,
    index,
  })
  const normalizedRoute = {
    ...route,
    strategyId: normalizeStrategyId({ strategyId: route.strategyId }),
  }
  assertConfiguredRouteStrategy({
    route,
    normalizedRoute,
    index,
    appConfig,
  })
  const pairs = pairsByStrategy.get(normalizedRoute.strategyId)
  if (!pairs || !Object.hasOwn(pairs, normalizedRoute.symbol)) {
    throw createExecutionRoutingError({
      message: `Execution route references unconfigured symbol ${normalizedRoute.symbol}` +
        ` for ${normalizedRoute.strategyId}`,
      code: EXECUTION_ROUTING_ERROR_CODES.MARKET_UNCONFIGURED,
      context: {
        strategyId: normalizedRoute.strategyId,
        symbol: normalizedRoute.symbol,
        routeIndex: index,
      },
    })
  }
  const pair = pairs[normalizedRoute.symbol]
  if (pair?.enabled !== true) {
    throw createExecutionRoutingError({
      message: `Execution route references disabled market ${normalizedRoute.symbol}`,
      code: EXECUTION_ROUTING_ERROR_CODES.MARKET_DISABLED,
      context: {
        strategyId: normalizedRoute.strategyId,
        symbol: normalizedRoute.symbol,
        routeIndex: index,
      },
    })
  }
  return {
    normalizedRoute,
    pair,
  }
}

function addConfiguredRoute({
  route,
  index,
  pairsByStrategy,
  appConfig,
  providerById,
  routeByStrategyMarket,
}) {
  const { normalizedRoute, pair } = resolveConfiguredRouteMarket({
    route,
    index,
    pairsByStrategy,
    appConfig,
  })
  const key = createRouteKey(normalizedRoute)
  if (routeByStrategyMarket.has(key)) {
    throw createExecutionRoutingError({
      message: `Execution routing contains a duplicate route for ${normalizedRoute.strategyId}` +
        `/${normalizedRoute.symbol}`,
      code: EXECUTION_ROUTING_ERROR_CODES.ROUTE_DUPLICATE,
      context: {
        strategyId: normalizedRoute.strategyId,
        symbol: normalizedRoute.symbol,
      },
    })
  }
  const provider = providerById.get(normalizedRoute.providerInstanceId)
  if (!provider) {
    throw createExecutionRoutingError({
      message: `Execution route for ${normalizedRoute.strategyId}/${normalizedRoute.symbol}` +
        ` references unknown provider instance ${normalizedRoute.providerInstanceId}`,
      code: EXECUTION_ROUTING_ERROR_CODES.PROVIDER_INSTANCE_NOT_FOUND,
      context: {
        strategyId: normalizedRoute.strategyId,
        symbol: normalizedRoute.symbol,
        providerInstanceId: normalizedRoute.providerInstanceId,
      },
    })
  }
  assertMarketExecutionProviderSelection({
    pair,
    provider,
    symbol: route.symbol,
  })
  routeByStrategyMarket.set(key, normalizedRoute.providerInstanceId)
}

function resolveConfiguredRoutes({ configuredRouting,
  pairsByStrategy,
  appConfig,
  providerById }) {
  if (
    !isRecord(configuredRouting) ||
    Object.keys(configuredRouting).some((key) => key !== "routes") ||
    !Array.isArray(configuredRouting.routes)
  ) {
    throw createExecutionRoutingError({
      message: "executionRouting must contain only a routes array",
      code: EXECUTION_ROUTING_ERROR_CODES.CONFIG_INVALID,
      context: { field: "executionRouting" },
    })
  }
  const routeByStrategyMarket = new Map()
  for (const [index, route] of configuredRouting.routes.entries()) {
    addConfiguredRoute({
      route,
      index,
      pairsByStrategy,
      appConfig,
      providerById,
      routeByStrategyMarket,
    })
  }
  return routeByStrategyMarket
}

function assertEnabledMarketsAreRouted({
  pairsByStrategy,
  routeByStrategyMarket,
}) {
  const missingMarkets = []
  for (const [strategyId, pairs] of pairsByStrategy) {
    for (const [symbol, pair] of Object.entries(pairs)) {
      if (pair?.enabled === true && !routeByStrategyMarket.has(createRouteKey({
        strategyId,
        symbol,
      }))) {
        missingMarkets.push(`${strategyId}/${symbol}`)
      }
    }
  }
  if (missingMarkets.length > 0) {
    throw createExecutionRoutingError({
      message: `Execution routing is missing enabled strategy-market routes: ${missingMarkets.join(", ")}`,
      code: EXECUTION_ROUTING_ERROR_CODES.MARKET_ROUTE_MISSING,
      context: {
        missingMarketCount: missingMarkets.length,
        firstMissingMarket: missingMarkets[0],
      },
    })
  }
}


function groupRoutesByProvider({ providers, routeByStrategyMarket }) {
  const routesByProvider = new Map(
    providers.map(({ providerInstanceId }) => [providerInstanceId, []]),
  )
  for (const [key, providerInstanceId] of routeByStrategyMarket) {
    const [strategyId, symbol] = JSON.parse(key)
    routesByProvider.get(providerInstanceId).push(Object.freeze({
      strategyId,
      symbol,
    }))
  }
  return routesByProvider
}

function createLegacyRouteAssignments({ provider, pairsByStrategy }) {
  const assignments = new Map()
  for (const [strategyId, pairs] of pairsByStrategy) {
    for (const [symbol, pair] of Object.entries(pairs)) {
      if (pair?.enabled !== true) {
        continue
      }
      if (pair.tradingEnvironment &&
          pair.tradingEnvironment !== TRADING_ENVIRONMENTS.BOTH &&
          pair.tradingEnvironment !== provider.environment) {
        continue
      }
      assignments.set(createRouteKey({
        strategyId,
        symbol,
      }), provider.providerInstanceId)
    }
  }
  return assignments
}

function matchesMarketBroker({ selectedBroker, providerType }) {
  return selectedBroker === BROKER_IDS.BINANCE &&
    providerType === PROVIDER_TYPES.BINANCE
}

function assignSingleProviderMarket({ provider, strategyId, symbol, pair, assignments }) {
  if (pair?.enabled !== true) {
    return
  }
  const marketEnvironment = pair.tradingEnvironment
  const environmentMatches = !marketEnvironment ||
    marketEnvironment === TRADING_ENVIRONMENTS.BOTH ||
    marketEnvironment === provider.environment
  const brokerMatches = pair.broker === undefined || matchesMarketBroker({
    selectedBroker: pair.broker,
    providerType: provider.providerType,
  })
  if (pair.broker !== undefined && !brokerMatches) {
    throw createExecutionRoutingError({
      message: `No configured provider instance matches broker ${pair.broker} for its trading environment`,
      code: EXECUTION_ROUTING_ERROR_CODES.BROKER_PROVIDER_NOT_FOUND,
      context: {
        strategyId,
        symbol,
        selectedBroker: typeof pair.broker === "string" ? pair.broker : null,
        marketEnvironment: typeof marketEnvironment === "string" ? marketEnvironment : null,
      },
    })
  }
  if (!environmentMatches) {
    return
  }
  assignments.set(createRouteKey({
    strategyId,
    symbol,
  }), provider.providerInstanceId)
}

function createSingleProviderRouteAssignments({ provider, pairsByStrategy }) {
  const assignments = new Map()
  for (const [strategyId, pairs] of pairsByStrategy) {
    for (const [symbol, pair] of Object.entries(pairs)) {
      assignSingleProviderMarket({
        provider,
        strategyId,
        symbol,
        pair,
        assignments,
      })
    }
  }
  return assignments
}

function createBrokerSelectedRouteAssignments({ providers, pairsByStrategy }) {
  const assignments = new Map()
  for (const [strategyId, pairs] of pairsByStrategy) {
    for (const [symbol, pair] of Object.entries(pairs)) {
      if (pair?.enabled !== true) {
        continue
      }
      if (typeof pair.broker !== "string" || !pair.broker.trim()) {
        throw createExecutionRoutingError({
          message: `Multi-provider Harvester configuration requires broker on enabled market ${strategyId}/${symbol}`,
          code: EXECUTION_ROUTING_ERROR_CODES.MARKET_BROKER_REQUIRED,
          context: {
            strategyId,
            symbol,
          },
        })
      }
      const candidates = providers.filter((provider) =>
        matchesMarketBroker({
          selectedBroker: pair.broker,
          providerType: provider.providerType,
        }) &&
        (!pair.tradingEnvironment ||
          pair.tradingEnvironment === TRADING_ENVIRONMENTS.BOTH ||
          pair.tradingEnvironment === provider.environment)
      )
      if (candidates.length === 0) {
        throw createExecutionRoutingError({
          message: `No configured provider instance matches broker ${pair.broker} for its trading environment`,
          code: EXECUTION_ROUTING_ERROR_CODES.BROKER_PROVIDER_NOT_FOUND,
          context: {
            strategyId,
            symbol,
            selectedBroker: typeof pair.broker === "string" ? pair.broker : null,
            marketEnvironment: typeof pair.tradingEnvironment === "string" ? pair.tradingEnvironment : null,
          },
        })
      }
      if (candidates.length > 1) {
        throw createExecutionRoutingError({
          message: `Market ${strategyId}/${symbol} has an ambiguous broker selection ${pair.broker};` +
            " configure one provider account or use explicit executionRouting.routes",
          code: EXECUTION_ROUTING_ERROR_CODES.BROKER_PROVIDER_AMBIGUOUS,
          context: {
            strategyId,
            symbol,
            selectedBroker: typeof pair.broker === "string" ? pair.broker : null,
            candidateCount: candidates.length,
          },
        })
      }
      assignments.set(createRouteKey({
        strategyId,
        symbol,
      }), candidates[0].providerInstanceId)
    }
  }
  return assignments
}

function resolveRouteAssignments({ appConfig, providers, pairsByStrategy, providerById }) {
  if (appConfig.executionRouting !== undefined) {
    const routeByStrategyMarket = resolveConfiguredRoutes({
      configuredRouting: appConfig.executionRouting,
      pairsByStrategy,
      appConfig,
      providerById,
    })
    assertEnabledMarketsAreRouted({
      pairsByStrategy,
      routeByStrategyMarket,
    })
    return routeByStrategyMarket
  }
  if (providers.length !== 1) {
    return createBrokerSelectedRouteAssignments({
      providers,
      pairsByStrategy,
    })
  }
  const [provider] = providers
  const hasMarketBrokerSelection = [...pairsByStrategy.values()].some((pairs) =>
    Object.values(pairs).some((pair) => pair?.enabled === true && pair.broker !== undefined)
  )
  if (hasMarketBrokerSelection) {
    return createSingleProviderRouteAssignments({
      provider,
      pairsByStrategy,
    })
  }
  return createLegacyRouteAssignments({
    provider,
    pairsByStrategy,
  })
}

function assertEveryProviderHasExecutionRoutes({ providers, routesByProvider }) {
  for (const provider of providers) {
    if (routesByProvider.get(provider.providerInstanceId)?.length === 0) {
      throw createExecutionRoutingError({
        message: `Provider instance ${provider.providerInstanceId} has no execution routes;` +
          " data-only provider instances are not supported",
        code: EXECUTION_ROUTING_ERROR_CODES.PROVIDER_HAS_NO_ROUTES,
        context: { providerInstanceId: provider.providerInstanceId },
      })
    }
  }
}

/**
 * Resolve each enabled executable strategy/market pair to one provider account.
 *
 * Route records retain strategy identity even when multiple strategies share
 * one symbol on the same provider. Market-data subscriptions are deduplicated
 * separately by resolveExecutionSymbolsByProvider().
 *
 * @param {{appConfig: object, providers: object[]}} input
 * @returns {ReadonlyMap<string, ReadonlyArray<{strategyId: string, symbol: string}>>}
 */
export function resolveExecutionRoutesByProvider({ appConfig, providers } = {}) {
  const providerById = assertProviderInstances(providers)
  const isLegacySingleProvider = appConfig.executionRouting === undefined && providers.length === 1
  const pairsByStrategy = getEnabledStrategyPairs({
    appConfig,
    allowMissingLegacyCg: isLegacySingleProvider,
  })
  const routeByStrategyMarket = resolveRouteAssignments({
    appConfig,
    providers,
    pairsByStrategy,
    providerById,
  })
  const routesByProvider = groupRoutesByProvider({
    providers,
    routeByStrategyMarket,
  })
  assertEveryProviderHasExecutionRoutes({
    providers,
    routesByProvider,
  })
  return new ReadonlyMap([...routesByProvider].map(([providerInstanceId, routes]) => [
    providerInstanceId,
    Object.freeze(routes),
  ]))
}

/**
 * Resolve the deduplicated market symbols required by each provider.
 *
 * @param {{appConfig: object, providers: object[]}} input
 * @returns {ReadonlyMap<string, ReadonlyArray<string>>}
 */
export function resolveExecutionSymbolsByProvider({ appConfig, providers } = {}) {
  const routesByProvider = resolveExecutionRoutesByProvider({
    appConfig,
    providers,
  })
  return new ReadonlyMap([...routesByProvider].map(([providerInstanceId, routes]) => [
    providerInstanceId,
    Object.freeze([...new Set(routes.map(({ symbol }) => symbol))]),
  ]))
}

