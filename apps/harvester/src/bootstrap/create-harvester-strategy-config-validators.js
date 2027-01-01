import { validateAggressiveConfiguration } from "../strategies/coin-grabber/aggressive/index.js"
import { validateConservativeConfiguration } from "../strategies/coin-grabber/conservative/index.js"
import { validateLegacyPositionReducerConfiguration } from "../strategies/legacy-position-reducer/index.js"
import { validateGridConfiguration } from "../strategies/grid/index.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"

export function createHarvesterStrategyConfigValidators() {
  return Object.freeze({
    shouldResolveMarketSpecification({ strategyId, strategyEnabled, pair, symbol, knownSymbols } = {}) {
      return strategyId !== StrategyId.GRID ||
        (strategyEnabled !== false && (pair?.enabled === true || knownSymbols?.has(symbol) === true))
    },
    validate({ config } = {}) {
      validateConservativeConfiguration(config)
      validateAggressiveConfiguration(config)
      validateLegacyPositionReducerConfiguration(config)
      validateGridConfiguration(config)
    },
  })
}
