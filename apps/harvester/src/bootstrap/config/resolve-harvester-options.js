import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { mapConfigValidatedData } from "../../application/events/lifecycle-event-dtos.js"
import { resolveRuntimeConfig, selectPairsForTradingMode } from "../../domain/app-config.js"
import { StrategyId, normalizeStrategyId } from "../../domain/strategies/strategy-ids.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import {
  createEffectiveHarvesterConfigurationFingerprint,
  EffectiveConfigurationError,
} from "../../domain/configuration/create-effective-strategy-configuration-fingerprint.js"
import { resolveTelegramOperatorConfig } from "../operator-control/resolve-telegram-operator-config.js"

function assertSupportedStrategyConfig(strategyConfig) {
  if (strategyConfig?.enabled !== true) {
    throw new Error("CG_coinGrabber strategy must remain enabled in app config")
  }
  if (strategyConfig.settings?.conservative?.enabled !== true) {
    throw new Error("Conservative strategy must remain enabled in CG_coinGrabber settings")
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
  if (![StrategyId.COIN_GRABBER, StrategyId.LEGACY_POSITION_REDUCER].includes(strategyId)) {
    throw new TypeError(`Unsupported execution strategy route: ${route.strategyId}`)
  }
  return {
    ...route,
    strategyId,
  }
}

function validateExecutionSymbolList({ executionSymbols, routeSymbols } = {}) {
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

function resolveExecutionRouteSymbols({ executionRoutes, executionSymbols } = {}) {
  if (executionRoutes === undefined) {
    return {
      conservativeExecutionSymbols: executionSymbols,
      legacyPositionReducerExecutionSymbols: undefined,
      executionSymbols,
      executionRoutes: undefined,
    }
  }
  if (!Array.isArray(executionRoutes)) {
    throw new TypeError("executionRoutes must be an array when supplied")
  }
  const symbolsByStrategy = new Map([
    [StrategyId.COIN_GRABBER, []],
    [StrategyId.LEGACY_POSITION_REDUCER, []],
  ])
  const normalizedRoutes = []
  const seenByStrategy = new Map([
    [StrategyId.COIN_GRABBER, new Set()],
    [StrategyId.LEGACY_POSITION_REDUCER, new Set()],
  ])
  for (const input of executionRoutes) {
    const route = validateExecutionRoute({ route: input })
    normalizedRoutes.push(route)
    const symbols = symbolsByStrategy.get(route.strategyId)
    const seen = seenByStrategy.get(route.strategyId)
    if (seen.has(route.symbol)) {
      const strategyName = route.strategyId === StrategyId.COIN_GRABBER ? "CG" : "LPR"
      throw new TypeError(`Execution routes contain a duplicate ${strategyName} market: ${route.symbol}`)
    }
    seen.add(route.symbol)
    symbols.push(route.symbol)
  }
  const conservativeExecutionSymbols = symbolsByStrategy.get(StrategyId.COIN_GRABBER)
  const legacyPositionReducerExecutionSymbols = symbolsByStrategy.get(StrategyId.LEGACY_POSITION_REDUCER)
  if (conservativeExecutionSymbols.length === 0 && legacyPositionReducerExecutionSymbols.length === 0) {
    throw new Error("This provider account has no enabled strategy execution routes")
  }
  const routeSymbols = [...new Set([
    ...conservativeExecutionSymbols,
    ...legacyPositionReducerExecutionSymbols,
  ])]
  validateExecutionSymbolList({
    executionSymbols,
    routeSymbols,
  })
  return {
    conservativeExecutionSymbols,
    legacyPositionReducerExecutionSymbols,
    executionSymbols: routeSymbols,
    executionRoutes: normalizedRoutes,
  }
}

function resolveLegacyPositionReducerPairs({ strategyConfig, tradingMode, executionSymbols } = {}) {
  if (executionSymbols === undefined || executionSymbols.length === 0) {
    return {}
  }
  if (strategyConfig?.enabled !== true) {
    throw new Error("legacy-position-reducer strategy must be explicitly enabled before it can receive execution routes")
  }
  if (!strategyConfig.pairs || typeof strategyConfig.pairs !== "object" || Array.isArray(strategyConfig.pairs)) {
    throw new TypeError("Legacy Position Reducer.pairs must be an object")
  }
  const selectedPairs = {}
  for (const symbol of executionSymbols) {
    const pair = strategyConfig.pairs[symbol]
    if (!pair || pair.enabled !== true) {
      throw new Error(`LPR execution route references market ${symbol}, which is not explicitly enabled`)
    }
    if (![TRADING_ENVIRONMENTS.TESTNET, TRADING_ENVIRONMENTS.LIVE, TRADING_ENVIRONMENTS.BOTH].includes(pair.tradingEnvironment)) {
      throw new Error(`LPR market ${symbol} has an unsupported tradingEnvironment`)
    }
    if (pair.tradingEnvironment !== TRADING_ENVIRONMENTS.BOTH &&
        pair.tradingEnvironment !== tradingMode) {
      throw new Error(`LPR market ${symbol} is not enabled for TRADING_MODE=${tradingMode}`)
    }
    selectedPairs[symbol] = Object.fromEntries(
      Object.entries(pair).filter(([key]) => key !== "tradingEnvironment"),
    )
  }
  return selectedPairs
}

function selectExecutionPairs({ pairs, executionSymbols }) {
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
    if (!Object.hasOwn(pairs, symbol)) {
      throw new TypeError(
        `Execution route references market ${symbol}, which is not enabled for the selected environment`,
      )
    }
    if (Object.hasOwn(selectedPairs, symbol)) {
      throw new TypeError(`Execution symbols contain duplicate market ${symbol}`)
    }
    selectedPairs[symbol] = pairs[symbol]
  }
  return selectedPairs
}

function resolveEffectivePairs({ strategyConfig, tradingMode, executionSymbols }) {
  if (executionSymbols === undefined && Object.keys(strategyConfig.pairs ?? {}).length === 0) {
    throw new Error("Conservative trading requires at least one enabled pair")
  }
  const environmentPairs = selectPairsForTradingMode({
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

function hasMarketVolatilityConfigurationConflict({ conservativePair, legacyPositionReducerPair } = {}) {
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
  const conservativePairs = strategyConfig?.pairs ?? {}
  const legacyPositionReducerPairs = legacyPositionReducerStrategyConfig?.pairs ?? {}
  for (const [symbol, conservativePair] of Object.entries(conservativePairs)) {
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
  })
  const conservativePairs = resolveEffectivePairs({
    strategyConfig,
    tradingMode,
    executionSymbols: routes.conservativeExecutionSymbols,
  })
  const legacyPositionReducerPairs = resolveLegacyPositionReducerPairs({
    strategyConfig: legacyPositionReducerStrategyConfig,
    tradingMode,
    executionSymbols: routes.legacyPositionReducerExecutionSymbols,
  })
  const marketPairs = {
    ...conservativePairs,
  }
  for (const [symbol, pair] of Object.entries(legacyPositionReducerPairs)) {
    if (!Object.hasOwn(marketPairs, symbol)) {
      marketPairs[symbol] = pair
    }
  }
  return {
    conservativePairs,
    legacyPositionReducerPairs,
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
}) {
  const strategies = {
    ...configuredAppConfig.strategies,
    CG_coinGrabber: {
      ...strategyConfig,
      pairs: conservativePairs,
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

function createConfigurationEvidence({ appConfig, tradingMode, tradingEnabled }) {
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

function publishValidatedConfiguration({ eventPublisher, validatedConfigurationData }) {
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.CONFIG_VALIDATED,
    dataResult: validatedConfigurationData,
  })
}

function logValidatedConfiguration({ logger, environment, brokerName, tradingMode, enabledSymbols }) {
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
  const recoveryComponentEnabled = configuredAppConfig.components?.recovery?.enabled !== false
  const configuredLegacyPositionReducerStrategy = configuredAppConfig.strategies?.[StrategyId.LEGACY_POSITION_REDUCER]
  // Recovery is an application-wide master switch. A statically enabled RS
  // config or an externally supplied RS route must never reactivate it.
  let legacyPositionReducerStrategyConfig = configuredLegacyPositionReducerStrategy
  if (!recoveryComponentEnabled && configuredLegacyPositionReducerStrategy) {
    legacyPositionReducerStrategyConfig = {
      ...configuredLegacyPositionReducerStrategy,
      enabled: false,
      pairs: {},
    }
  }
  const effectiveExecutionRoutes = executionRoutes === undefined || recoveryComponentEnabled
    ? executionRoutes
    : executionRoutes.filter((route) => route?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER)
  let effectiveExecutionSymbols = executionSymbols
  if (!recoveryComponentEnabled && executionRoutes !== undefined) {
    effectiveExecutionSymbols = effectiveExecutionRoutes.map((route) => route.symbol)
  }
  if (legacyPositionReducerStrategyConfig?.enabled === true && effectiveExecutionRoutes === undefined) {
    throw new Error("Enabled LPR markets require explicit strategy/market execution routes")
  }
  const resolvedPairs = resolveConservativeRuntimePairs({
    strategyConfig,
    legacyPositionReducerStrategyConfig,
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

function resolveMarketPriceStrategyIds({ marketPairs, conservativePairs, legacyPositionReducerPairs } = {}) {
  const strategyIdsBySymbol = {}
  for (const symbol of Object.keys(marketPairs ?? {})) {
    const isConservativeOwner = Object.hasOwn(conservativePairs ?? {}, symbol)
    const isLegacyPositionReducerOwner = Object.hasOwn(legacyPositionReducerPairs ?? {}, symbol)
    if (isConservativeOwner === isLegacyPositionReducerOwner) {
      strategyIdsBySymbol[symbol] = null
      continue
    }
    strategyIdsBySymbol[symbol] = isConservativeOwner
      ? StrategyId.COIN_GRABBER
      : StrategyId.LEGACY_POSITION_REDUCER
  }
  return Object.freeze(strategyIdsBySymbol)
}

function createResolvedHarvesterOptions({ resolved, eventPublisher, logger, executionRoutes } = {}) {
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
    enabledSymbols: Object.freeze(resolved.evidence.enabledSymbols),
    marketSymbols: Object.freeze(Object.keys(resolved.resolvedPairs.marketPairs)),
    executionSymbols: Object.freeze(resolved.resolvedPairs.executionSymbols),
    configurationFingerprint: resolved.evidence.effectiveConfiguration.fingerprint,
    environment: resolved.runtime.environment,
    brokerName: resolved.runtime.brokerName,
    tradingMode: resolved.runtime.tradingMode,
    tradingEnabled: resolved.runtime.tradingEnabled && resolved.evidence.enabledSymbols.length > 0,
    executionRoutes: Object.freeze([...(resolved.resolvedPairs.executionRoutes ?? executionRoutes ?? [])]),
    marketPriceStrategyIds: resolveMarketPriceStrategyIds({
      marketPairs: resolved.resolvedPairs.marketPairs,
      conservativePairs: resolved.resolvedPairs.conservativePairs,
      legacyPositionReducerPairs: resolved.resolvedPairs.legacyPositionReducerPairs,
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
  })
}
