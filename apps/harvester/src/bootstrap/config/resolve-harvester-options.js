import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { mapConfigValidatedData } from "../../application/events/lifecycle-event-dtos.js"
import { resolveRuntimeConfig } from "../../infrastructure/config/app-config.js"
import { selectConservativePairsForTradingMode } from "../../strategies/coin-grabber/conservative/index.js"
import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../domain/external-orders-policy.js"
import { resolveLegacyPositionReducerPairs } from "./resolve-legacy-position-reducer-pairs.js"
import {
  createEffectiveHarvesterConfigurationFingerprint,
  EffectiveConfigurationError,
} from "../../domain/configuration/create-effective-strategy-configuration-fingerprint.js"
import { resolveTelegramOperatorConfig } from "../operator-control/resolve-telegram-operator-config.js"

function assertSupportedStrategyConfig(strategyConfig) {
  if (strategyConfig?.enabled !== true) {
    return
  }
  if (strategyConfig.settings?.conservative?.enabled !== true) {
    throw new Error("Conservative strategy must remain enabled when the CG strategy is enabled")
  }
  if (strategyConfig.settings?.aggressive?.enabled === true) {
    throw new Error(
      "Aggressive strategy is disabled and deferred; set strategies.CG_coinGrabber.settings.aggressive.enabled=false",
    )
  }
}

function validateExecutionRoute({ route } = {}) {
  if (!route || typeof route !== "object" ||
      typeof route.strategyId !== "string" ||
      typeof route.symbol !== "string" ||
      !route.symbol.trim()) {
    throw new TypeError("executionRoutes must contain strategyId and non-empty symbol values")
  }
  const strategyId = normalizeStrategyId({ strategyId: route.strategyId })
  if (![StrategyId.COIN_GRABBER,
  StrategyId.LEGACY_POSITION_REDUCER,
  StrategyId.GRID].includes(strategyId)) {
    throw new TypeError(`Unsupported execution strategy route: ${route.strategyId}`)
  }
  return {
    ...route,
    strategyId,
  }
}

function validateExecutionSymbolList({ executionSymbols,
routeSymbols } = {}) {
  if (executionSymbols === undefined) {
    return
  }
  if (!Array.isArray(executionSymbols)) {
    throw new TypeError("executionSymbols must be an array when executionRoutes are supplied")
  }
  const supplied = new Set(executionSymbols)
  if (supplied.size !== executionSymbols.length ||
      executionSymbols.some((symbol) => typeof symbol !== "string" || !symbol.trim()) ||
      supplied.size !== routeSymbols.length ||
      routeSymbols.some((symbol) => !supplied.has(symbol))) {
    throw new TypeError("executionSymbols must match the deduplicated symbols in executionRoutes")
  }
}

function createExecutionRouteSymbolMap() {
  const strategyIds = [
    StrategyId.COIN_GRABBER,
    StrategyId.LEGACY_POSITION_REDUCER,
    StrategyId.GRID,
  ]
  return new Map(strategyIds.map((strategyId) => [strategyId,
  []]))
}

function createExecutionRouteSeenMap() {
  const strategyIds = [
    StrategyId.COIN_GRABBER,
    StrategyId.LEGACY_POSITION_REDUCER,
    StrategyId.GRID,
  ]
  return new Map(strategyIds.map((strategyId) => [strategyId,
  new Set()]))
}

function addExecutionRoute({ input,
normalizedRoutes,
symbolsByStrategy,
seenByStrategy }) {
  const route = validateExecutionRoute({ route: input })
  const symbols = symbolsByStrategy.get(route.strategyId)
  const seen = seenByStrategy.get(route.strategyId)
  if (seen.has(route.symbol)) {
    throw new TypeError(`Execution routes contain a duplicate ${route.strategyId} market: ${route.symbol}`)
  }
  seen.add(route.symbol)
  symbols.push(route.symbol)
  normalizedRoutes.push(route)
}

function resolveExecutionRouteSymbols({
  executionRoutes,
  executionSymbols,
  strategyConfig,
  legacyPositionReducerStrategyConfig,
  gridStrategyConfig,
} = {}) {
  if (executionRoutes === undefined && executionSymbols === undefined) {
    return {
      conservativeExecutionSymbols: strategyConfig?.enabled === true ? undefined : [],
      legacyPositionReducerExecutionSymbols: undefined,
      gridExecutionSymbols: undefined,
      executionSymbols: undefined,
      executionRoutes: undefined,
    }
  }

  const strategyConfigs = new Map([
    [StrategyId.COIN_GRABBER, strategyConfig],
    [StrategyId.LEGACY_POSITION_REDUCER, legacyPositionReducerStrategyConfig],
    [StrategyId.GRID, gridStrategyConfig],
  ])
  let suppliedRoutes = executionRoutes
  let inferredRoutes = false

  if (suppliedRoutes === undefined) {
    if (!Array.isArray(executionSymbols)) {
      throw new TypeError("executionSymbols must be an array when supplied")
    }
    inferredRoutes = true
    suppliedRoutes = []
    for (const symbol of executionSymbols) {
      if (typeof symbol !== "string" || !symbol.trim()) {
        throw new TypeError("executionSymbols must contain non-empty market symbols")
      }
      for (const [strategyId, config] of strategyConfigs) {
        if (config?.enabled !== true || config.pairs?.[symbol]?.enabled !== true) {
          continue
        }
        suppliedRoutes.push({ strategyId, symbol })
      }
    }
  }

  if (!Array.isArray(suppliedRoutes)) {
    throw new TypeError("executionRoutes must be an array when supplied")
  }
  const rawRouteSymbols = [...new Set(suppliedRoutes.map((route) => route?.symbol))]
  if (!inferredRoutes) {
    validateExecutionSymbolList({
      executionSymbols,
      routeSymbols: rawRouteSymbols,
    })
  }

  const normalizedRoutes = []
  const symbolsByStrategy = createExecutionRouteSymbolMap()
  const seenByStrategy = createExecutionRouteSeenMap()
  for (const input of suppliedRoutes) {
    const route = validateExecutionRoute({ input })
    const strategyConfig = strategyConfigs.get(route.strategyId)
    if (strategyConfig?.enabled !== true) {
      continue
    }
    addExecutionRoute({
      input: route,
      normalizedRoutes,
      symbolsByStrategy,
      seenByStrategy,
    })
  }

  const conservativeExecutionSymbols = symbolsByStrategy.get(StrategyId.COIN_GRABBER)
  const legacyPositionReducerExecutionSymbols = symbolsByStrategy.get(StrategyId.LEGACY_POSITION_REDUCER)
  const gridExecutionSymbols = symbolsByStrategy.get(StrategyId.GRID)
  const routeSymbols = [...new Set([
    ...conservativeExecutionSymbols,
    ...legacyPositionReducerExecutionSymbols,
    ...gridExecutionSymbols,
  ])]
  if (routeSymbols.length === 0) {
    const hasEnabledStrategy = [...strategyConfigs.values()].some((config) => config?.enabled === true)
    if (hasEnabledStrategy) {
      throw new Error("This provider account has no enabled strategy execution routes")
    }
    return {
      conservativeExecutionSymbols: [],
      legacyPositionReducerExecutionSymbols: [],
      gridExecutionSymbols: [],
      executionSymbols: [],
      executionRoutes: [],
    }
  }
  return {
    conservativeExecutionSymbols,
    legacyPositionReducerExecutionSymbols,
    gridExecutionSymbols,
    executionSymbols: routeSymbols,
    executionRoutes: normalizedRoutes,
  }
}

function validateGridExecutionPair({
      pair,
      symbol,
      tradingMode,
    }) {
  if (!pair || pair.enabled !== true) {
    throw new Error(`Grid execution route references market ${symbol}, which is not explicitly enabled`)
  }
  const supportedEnvironments = [
    TRADING_ENVIRONMENTS.TESTNET,
    TRADING_ENVIRONMENTS.LIVE,
    TRADING_ENVIRONMENTS.BOTH,
  ]
  if (!supportedEnvironments.includes(pair.tradingEnvironment)) {
    throw new Error(`Grid market ${symbol} has an unsupported tradingEnvironment`)
  }
  if (pair.tradingEnvironment !== TRADING_ENVIRONMENTS.BOTH &&
      pair.tradingEnvironment !== tradingMode) {
    throw new Error(`Grid market ${symbol} is not enabled for TRADING_MODE=${tradingMode}`)
  }
}

function normalizeGridExecutionPair(pair) {
  return {
    ...Object.fromEntries(
      Object.entries(pair).filter(([key]) =>
        key !== "tradingEnvironment" && key !== "enabled"),
    ),
    enabled: true,
    tradingEnvironment: pair.tradingEnvironment,
    externalOrdersPolicy: pair.externalOrdersPolicy ?? EXTERNAL_ORDERS_POLICIES.IGNORE,
    enableVolatilityProtection: pair.enableVolatilityProtection ?? false,
  }
}

function resolveGridPairs({ strategyConfig, tradingMode, executionSymbols } = {}) {
  if (executionSymbols === undefined) {
    if (strategyConfig?.enabled === true) {
      throw new Error("Enabled Grid markets require explicit strategy/market execution routes")
    }
    return {}
  }
  if (executionSymbols.length === 0) {
    return {}
  }
  if (strategyConfig?.enabled !== true) {
    throw new Error("Grid execution routes require strategies.grid.enabled=true")
  }
  if (!strategyConfig.pairs || typeof strategyConfig.pairs !== "object" ||
      Array.isArray(strategyConfig.pairs)) {
    throw new TypeError("Grid.pairs must be an object")
  }
  const selectedPairs = {}
  for (const symbol of executionSymbols) {
    const pair = strategyConfig.pairs[symbol]
    validateGridExecutionPair({
      pair,
      symbol,
      tradingMode,
    })
    selectedPairs[symbol] = normalizeGridExecutionPair(pair)
  }
  return selectedPairs
}

function selectExecutionPairs({ pairs,
executionSymbols }) {
  if (executionSymbols === undefined) {
    return pairs
  }
  if (!Array.isArray(executionSymbols)) {
    throw new TypeError("executionSymbols must be an array when supplied")
  }
  if (executionSymbols.length === 0) {
    return {}
  }
  const selectedPairs = {}
  for (const symbol of executionSymbols) {
    if (typeof symbol !== "string" || !symbol.trim()) {
      throw new TypeError("executionSymbols must contain non-empty market symbols")
    }
    if (!Object.hasOwn(pairs,
    symbol)) {
      throw new TypeError(
        `Execution route references market ${symbol}, which is not enabled for the selected environment`,
      )
    }
    if (Object.hasOwn(selectedPairs,
    symbol)) {
      throw new TypeError(`Execution symbols contain duplicate market ${symbol}`)
    }
    selectedPairs[symbol] = pairs[symbol]
  }
  return selectedPairs
}

function resolveEffectivePairs({ strategyConfig,
tradingMode,
executionSymbols }) {
  if (executionSymbols === undefined && Object.keys(strategyConfig.pairs ?? {}).length === 0) {
    throw new Error("Conservative trading requires at least one enabled pair")
  }
  const environmentPairs = selectConservativePairsForTradingMode({
    pairs: strategyConfig.pairs,
    tradingMode,
  })
  const pairs = selectExecutionPairs({
    pairs: environmentPairs,
    executionSymbols,
  })
  if (Object.keys(pairs).length === 0 && executionSymbols === undefined) {
    throw new Error(`No CG_coinGrabber pairs configured for TRADING_MODE=${tradingMode}`)
  }
  return pairs
}

function hasMarketVolatilityConfigurationConflict({ conservativePair,
legacyPositionReducerPair } = {}) {
  return conservativePair?.enabled === true &&
    legacyPositionReducerPair?.enabled === true &&
    typeof conservativePair.enableVolatilityProtection === "boolean" &&
    typeof legacyPositionReducerPair.enableVolatilityProtection === "boolean" &&
    conservativePair.enableVolatilityProtection !== legacyPositionReducerPair.enableVolatilityProtection
}

function assertConsistentMarketVolatilityConfiguration({
  strategyConfig,
  legacyPositionReducerStrategyConfig,
} = {}) {
  if (strategyConfig?.enabled !== true || legacyPositionReducerStrategyConfig?.enabled !== true) {
    return
  }
  const conservativePairs = strategyConfig?.pairs ?? {}
  const legacyPositionReducerPairs = legacyPositionReducerStrategyConfig?.pairs ?? {}
  for (const [symbol,
  conservativePair] of Object.entries(conservativePairs)) {
    if (hasMarketVolatilityConfigurationConflict({
      conservativePair,
      legacyPositionReducerPair: legacyPositionReducerPairs[symbol],
    })) {
      throw new TypeError(`Market ${symbol} has conflicting volatility protection settings for CG and LPR`)
    }
  }
}

function resolveConservativeRuntimePairs({
  strategyConfig,
  legacyPositionReducerStrategyConfig,
  gridStrategyConfig,
  tradingMode,
  executionSymbols,
  executionRoutes,
} = {}) {
  assertConsistentMarketVolatilityConfiguration({
    strategyConfig,
    legacyPositionReducerStrategyConfig,
  })
  const routes = resolveExecutionRouteSymbols({
    executionRoutes,
    executionSymbols,
    strategyConfig,
    legacyPositionReducerStrategyConfig,
    gridStrategyConfig,
  })
  const conservativePairs = strategyConfig?.enabled === true
    ? resolveEffectivePairs({
      strategyConfig,
      tradingMode,
      executionSymbols: routes.conservativeExecutionSymbols,
    })
    : {}
  const legacyPositionReducerPairs = resolveLegacyPositionReducerPairs({
    strategyConfig: legacyPositionReducerStrategyConfig,
    tradingMode,
    executionSymbols: routes.legacyPositionReducerExecutionSymbols,
  })
  const gridPairs = resolveGridPairs({
    strategyConfig: gridStrategyConfig,
    tradingMode,
    executionSymbols: routes.gridExecutionSymbols,
  })
  const marketPairs = { ...conservativePairs }
  for (const [symbol,
  pair] of Object.entries(legacyPositionReducerPairs)) {
    if (!Object.hasOwn(marketPairs,
    symbol)) {
      marketPairs[symbol] = pair
    }
  }
  for (const [symbol,
  pair] of Object.entries(gridPairs)) {
    if (!Object.hasOwn(marketPairs,
    symbol)) {
      marketPairs[symbol] = pair
    }
  }
  return {
    conservativePairs,
    legacyPositionReducerPairs,
    gridPairs,
    marketPairs,
    executionSymbols: routes.executionSymbols ?? Object.keys(marketPairs),
    executionRoutes: routes.executionRoutes,
  }
}

function createEffectiveAppConfig({
  configuredAppConfig,
  strategyConfig,
  conservativePairs,
  legacyPositionReducerStrategyConfig,
  legacyPositionReducerPairs,
  gridStrategyConfig,
  gridPairs,
}) {
  const strategies = {
    ...configuredAppConfig.strategies,
    CG_coinGrabber: {
      ...strategyConfig,
      pairs: conservativePairs,
    },
    [StrategyId.GRID]: {
      ...(gridStrategyConfig ?? {}),
      enabled: Object.keys(gridPairs).length > 0,
      pairs: gridPairs,
    },
  }
  if (legacyPositionReducerStrategyConfig) {
    strategies[StrategyId.LEGACY_POSITION_REDUCER] = {
      ...legacyPositionReducerStrategyConfig,
      enabled: Object.keys(legacyPositionReducerPairs).length > 0,
      pairs: legacyPositionReducerPairs,
    }
  }
  return {
    ...configuredAppConfig,
    strategies,
  }
}

function createConfigurationEvidence({ appConfig,
tradingMode,
tradingEnabled }) {
  const effectiveConfiguration = createEffectiveHarvesterConfigurationFingerprint({
    strategies: appConfig.strategies,
  })
  const enabledSymbols = [...effectiveConfiguration.enabledMarkets]
  const validatedConfigurationData = mapConfigValidatedData({
    enabledMarkets: enabledSymbols,
    strategyMode: "conservative",
    tradingMode,
    configurationFingerprint: effectiveConfiguration.fingerprint,
    tradingEnabled: tradingEnabled && enabledSymbols.length > 0,
  })
  if (validatedConfigurationData?.ok !== true) {
    throw new EffectiveConfigurationError({
      path: "config.validated",
      expected: "a complete effective-configuration evidence DTO",
    })
  }
  return {
    effectiveConfiguration,
    enabledSymbols,
    validatedConfigurationData,
  }
}

function publishValidatedConfiguration({ eventPublisher,
validatedConfigurationData }) {
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.CONFIG_VALIDATED,
    dataResult: validatedConfigurationData,
  })
}

function logValidatedConfiguration({ logger,
environment,
brokerName,
tradingMode,
enabledSymbols }) {
  const log = {
    message: "App configuration validated",
    environment,
    broker: brokerName,
    tradingMode,
    enabledSymbols,
    strategyMode: `conservative-${tradingMode}`,
  }
  if (typeof logger?.system === "function") {
    logger.system(log)
  } else {
    logger?.info?.(log)
  }
}

function publishConfigurationEvidence({
  eventPublisher,
  logger,
  runtime,
  evidence,
} = {}) {
  publishValidatedConfiguration({
    eventPublisher,
    validatedConfigurationData: evidence.validatedConfigurationData,
  })
  logValidatedConfiguration({
    logger,
    environment: runtime.environment,
    brokerName: runtime.brokerName,
    tradingMode: runtime.tradingMode,
    enabledSymbols: evidence.enabledSymbols,
  })
}

function createResolvedHarvesterRuntime({
  configuredAppConfig,
  env,
  executionSymbols,
  executionRoutes,
} = {}) {
  const strategyConfig = configuredAppConfig.strategies?.CG_coinGrabber
  assertSupportedStrategyConfig(strategyConfig)
  const runtime = resolveRuntimeConfig({
    tradingMode: env.TRADING_MODE,
    environment: env.NODE_ENV,
  })
  const legacyPositionReducerStrategyConfig =
    configuredAppConfig.strategies?.[StrategyId.LEGACY_POSITION_REDUCER]
  const gridStrategyConfig = configuredAppConfig.strategies?.[StrategyId.GRID]
  const effectiveExecutionRoutes = executionRoutes
  const effectiveExecutionSymbols = executionSymbols
  if (legacyPositionReducerStrategyConfig?.enabled === true && effectiveExecutionRoutes === undefined && effectiveExecutionSymbols === undefined) {
    throw new Error("Enabled LPR markets require explicit strategy/market execution routes")
  }
  if (gridStrategyConfig?.enabled === true && effectiveExecutionRoutes === undefined && effectiveExecutionSymbols === undefined) {
    throw new Error("Enabled Grid markets require explicit strategy/market execution routes")
  }
  const resolvedPairs = resolveConservativeRuntimePairs({
    strategyConfig,
    legacyPositionReducerStrategyConfig,
    gridStrategyConfig,
    tradingMode: runtime.tradingMode,
    executionSymbols: effectiveExecutionSymbols,
    executionRoutes: effectiveExecutionRoutes,
  })
  const appConfig = createEffectiveAppConfig({
    configuredAppConfig,
    strategyConfig,
    conservativePairs: resolvedPairs.conservativePairs,
    legacyPositionReducerStrategyConfig,
    legacyPositionReducerPairs: resolvedPairs.legacyPositionReducerPairs,
    gridStrategyConfig,
    gridPairs: resolvedPairs.gridPairs,
  })
  const evidence = createConfigurationEvidence({
    appConfig,
    tradingMode: runtime.tradingMode,
    tradingEnabled: runtime.tradingEnabled,
  })
  return {
    appConfig,
    strategyConfig,
    runtime,
    resolvedPairs,
    evidence,
  }
}

function resolveMarketPriceStrategyIds({
  marketPairs,
  conservativePairs,
  legacyPositionReducerPairs,
  gridPairs,
} = {}) {
  const strategyIdsBySymbol = {}
  for (const symbol of Object.keys(marketPairs ?? {})) {
    const owners = [
      Object.hasOwn(conservativePairs ?? {},
      symbol) ? StrategyId.COIN_GRABBER : undefined,
      Object.hasOwn(legacyPositionReducerPairs ?? {},
      symbol) ? StrategyId.LEGACY_POSITION_REDUCER : undefined,
      Object.hasOwn(gridPairs ?? {},
      symbol) ? StrategyId.GRID : undefined,
    ].filter(Boolean)
    strategyIdsBySymbol[symbol] = owners.length === 1 ? owners[0] : null
  }
  return Object.freeze(strategyIdsBySymbol)
}

function createResolvedHarvesterOptions({ resolved,
eventPublisher,
logger,
executionRoutes,
env } = {}) {
  publishConfigurationEvidence({
    eventPublisher,
    logger,
    runtime: resolved.runtime,
    evidence: resolved.evidence,
  })
  return Object.freeze({
    appConfig: resolved.appConfig,
    settings: resolved.strategyConfig.settings,
    pairs: Object.freeze(resolved.resolvedPairs.marketPairs),
    conservativePairs: Object.freeze(resolved.resolvedPairs.conservativePairs),
    legacyPositionReducerPairs: Object.freeze(resolved.resolvedPairs.legacyPositionReducerPairs),
    gridPairs: Object.freeze(resolved.resolvedPairs.gridPairs),
    enabledSymbols: Object.freeze(resolved.evidence.enabledSymbols),
    marketSymbols: Object.freeze(Object.keys(resolved.resolvedPairs.marketPairs)),
    executionSymbols: Object.freeze(resolved.resolvedPairs.executionSymbols),
    configurationFingerprint: resolved.evidence.effectiveConfiguration.fingerprint,
    environment: resolved.runtime.environment,
    brokerName: resolved.runtime.brokerName,
    tradingMode: resolved.runtime.tradingMode,
    tradingEnabled: resolved.runtime.tradingEnabled && resolved.evidence.enabledSymbols.length > 0,
    promoteLprSellOrderTraceToWarn: env?.DEBUG_LPR_SELL_ORDER === "enabled",
    executionRoutes: Object.freeze([...(resolved.resolvedPairs.executionRoutes ?? executionRoutes ?? [])]),
    marketPriceStrategyIds: resolveMarketPriceStrategyIds({
      marketPairs: resolved.resolvedPairs.marketPairs,
      conservativePairs: resolved.resolvedPairs.conservativePairs,
      legacyPositionReducerPairs: resolved.resolvedPairs.legacyPositionReducerPairs,
      gridPairs: resolved.resolvedPairs.gridPairs,
    }),
  })
}

export async function resolveHarvesterOptions({
  configSource,
  appConfig: suppliedAppConfig,
  loadConfig,
  env = process.env,
  eventPublisher,
  logger,
  executionSymbols,
  executionRoutes,
} = {}) {
  const loadedAppConfig = suppliedAppConfig ?? await loadConfig(configSource)
  const configuredAppConfig = resolveTelegramOperatorConfig({
    appConfig: loadedAppConfig,
    env,
  })
  const resolved = createResolvedHarvesterRuntime({
    configuredAppConfig,
    env,
    executionSymbols,
    executionRoutes,
  })
  return createResolvedHarvesterOptions({
    resolved,
    eventPublisher,
    logger,
    executionRoutes: resolved.resolvedPairs.executionRoutes,
    env,
  })
}
