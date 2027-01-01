import { validateAggressiveConfiguration } from "../strategies/coin-grabber/aggressive/index.js"
import { validateConservativeConfiguration } from "../strategies/coin-grabber/conservative/index.js"
import { validateLegacyPositionReducerConfiguration } from "../strategies/legacy-position-reducer/index.js"
import { validateGridConfiguration } from "../strategies/grid/index.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"

export function createHarvesterStrategyConfigValidators() {
  return Object.freeze({
    shouldResolveMarketSpecification({ strategyId, strategyEnabled, pair, symbol, knownSymbols } = {}) {
      const independentlyDisabled = strategyId === StrategyId.COIN_GRABBER ||
        strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE ||
        strategyId === StrategyId.GRID ||
        strategyId === StrategyId.LEGACY_POSITION_REDUCER
      if (independentlyDisabled && strategyEnabled === false) {
        return false
      }
      if (strategyId === StrategyId.GRID) {
        return pair?.enabled === true || knownSymbols?.has(symbol) === true
      }
      return true
    },
    validate({ config } = {}) {
      validateConservativeConfiguration(config)
      validateAggressiveConfiguration(config)
      validateLegacyPositionReducerConfiguration(config)
      validateGridConfiguration(config)
    },
  })
}
