import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../domain/external-orders-policy.js"

function validateLegacyPositionReducerPair({ pair, symbol, tradingMode }) {
  if (!pair || pair.enabled !== true) {
    throw new Error(`LPR execution route references market ${symbol}, which is not explicitly enabled`)
  }
  const supportedEnvironments = Object.values(TRADING_ENVIRONMENTS)
  if (!supportedEnvironments.includes(pair.tradingEnvironment)) {
    throw new Error(`LPR market ${symbol} has an unsupported tradingEnvironment`)
  }
  if (pair.tradingEnvironment !== TRADING_ENVIRONMENTS.BOTH &&
      pair.tradingEnvironment !== tradingMode) {
    throw new Error(`LPR market ${symbol} is not enabled for TRADING_MODE=${tradingMode}`)
  }
}

function normalizeLegacyPositionReducerPair(pair) {
  return {
    ...Object.fromEntries(
      Object.entries(pair).filter(([key]) => key !== "tradingEnvironment"),
    ),
    externalOrdersPolicy: pair.externalOrdersPolicy ?? EXTERNAL_ORDERS_POLICIES.IGNORE,
  }
}

export function resolveLegacyPositionReducerPairs({
  strategyConfig,
  tradingMode,
  executionSymbols,
} = {}) {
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
    validateLegacyPositionReducerPair({
      pair,
      symbol,
      tradingMode,
    })
    selectedPairs[symbol] = normalizeLegacyPositionReducerPair(pair)
  }
  return selectedPairs
}
