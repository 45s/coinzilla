import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

function validateExecutionRoute({ route } = {}) {
  if (!route || typeof route !== "object" ||
      typeof route.strategyId !== "string" ||
      typeof route.symbol !== "string" ||
      !route.symbol.trim()) {
    throw new TypeError("executionRoutes must contain strategyId and non-empty symbol values")
  }
  const strategyId = normalizeStrategyId({ strategyId: route.strategyId })
  const supported = [
    StrategyId.COIN_GRABBER,
    StrategyId.LEGACY_POSITION_REDUCER,
    StrategyId.GRID,
  ]
  if (!supported.includes(strategyId)) {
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
  const invalid = supplied.size !== executionSymbols.length ||
    executionSymbols.some((symbol) => typeof symbol !== "string" || !symbol.trim()) ||
    supplied.size !== routeSymbols.length ||
    routeSymbols.some((symbol) => !supplied.has(symbol))
  if (invalid) {
    throw new TypeError("executionSymbols must match the deduplicated symbols in executionRoutes")
  }
}

function createStrategyConfigMap({
  strategyConfig,
  legacyPositionReducerStrategyConfig,
  gridStrategyConfig,
} = {}) {
  return new Map([
    [StrategyId.COIN_GRABBER, strategyConfig],
    [StrategyId.LEGACY_POSITION_REDUCER, legacyPositionReducerStrategyConfig],
    [StrategyId.GRID, gridStrategyConfig],
  ])
}

function inferExecutionRoutes({ executionSymbols, strategyConfigs } = {}) {
  if (!Array.isArray(executionSymbols)) {
    throw new TypeError("executionSymbols must be an array when supplied")
  }
  const routes = []
  for (const symbol of executionSymbols) {
    if (typeof symbol !== "string" || !symbol.trim()) {
      throw new TypeError("executionSymbols must contain non-empty market symbols")
    }
    for (const [strategyId, config] of strategyConfigs) {
      const pair = config?.pairs?.[symbol]
      if (config?.enabled === true && pair?.enabled === true) {
        routes.push({
          strategyId,
          symbol,
        })
      }
    }
  }
  return routes
}

function createStrategyRouteState() {
  const strategyIds = [
    StrategyId.COIN_GRABBER,
    StrategyId.LEGACY_POSITION_REDUCER,
    StrategyId.GRID,
  ]
  return {
    symbolsByStrategy: new Map(strategyIds.map((id) => [id, []])),
    seenByStrategy: new Map(strategyIds.map((id) => [id, new Set()])),
    normalizedRoutes: [],
  }
}

function appendExecutionRoute({ route, state } = {}) {
  const symbols = state.symbolsByStrategy.get(route.strategyId)
  const seen = state.seenByStrategy.get(route.strategyId)
  if (seen.has(route.symbol)) {
    throw new TypeError(`Execution routes contain a duplicate ${route.strategyId} market: ${route.symbol}`)
  }
  seen.add(route.symbol)
  symbols.push(route.symbol)
  state.normalizedRoutes.push(route)
}

function collectEnabledExecutionRoutes({ suppliedRoutes, strategyConfigs } = {}) {
  const state = createStrategyRouteState()
  for (const input of suppliedRoutes) {
    const route = validateExecutionRoute({ route: input })
    if (strategyConfigs.get(route.strategyId)?.enabled !== true) {
      continue
    }
    appendExecutionRoute({
      route,
      state,
    })
  }
  return state
}

function createExecutionRouteResult({ state } = {}) {
  const conservativeExecutionSymbols = state.symbolsByStrategy.get(StrategyId.COIN_GRABBER)
  const legacyPositionReducerExecutionSymbols = state.symbolsByStrategy.get(StrategyId.LEGACY_POSITION_REDUCER)
  const gridExecutionSymbols = state.symbolsByStrategy.get(StrategyId.GRID)
  const executionSymbols = [...new Set([
    ...conservativeExecutionSymbols,
    ...legacyPositionReducerExecutionSymbols,
    ...gridExecutionSymbols,
  ])]
  if (executionSymbols.length === 0) {
    throw new Error("This provider account has no enabled strategy execution routes")
  }
  return {
    conservativeExecutionSymbols,
    legacyPositionReducerExecutionSymbols,
    gridExecutionSymbols,
    executionSymbols,
    executionRoutes: state.normalizedRoutes,
  }
}

export function resolveExecutionRouteSymbols({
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
  const strategyConfigs = createStrategyConfigMap({
    strategyConfig,
    legacyPositionReducerStrategyConfig,
    gridStrategyConfig,
  })
  const inferredRoutes = executionRoutes === undefined
  const suppliedRoutes = inferredRoutes
    ? inferExecutionRoutes({
      executionSymbols,
      strategyConfigs,
    })
    : executionRoutes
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
  return createExecutionRouteResult({
    state: collectEnabledExecutionRoutes({
      suppliedRoutes,
      strategyConfigs,
    }),
  })
}
