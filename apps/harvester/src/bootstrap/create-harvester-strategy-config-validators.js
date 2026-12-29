import { validateAggressiveConfiguration } from "../strategies/coin-grabber/aggressive/index.js"
import { validateConservativeConfiguration } from "../strategies/coin-grabber/conservative/index.js"
import { validateLegacyPositionReducerConfiguration } from "../strategies/legacy-position-reducer/index.js"
import { validateClassicSpotGridConfiguration } from "../strategies/spot-grid/infrastructure/validate-config.js"

export function createHarvesterStrategyConfigValidators() {
  return Object.freeze({
    validate({ config } = {}) {
      validateConservativeConfiguration(config)
      validateAggressiveConfiguration(config)
      validateLegacyPositionReducerConfiguration(config)
      validateClassicSpotGridConfiguration(config)
    },
  })
}
