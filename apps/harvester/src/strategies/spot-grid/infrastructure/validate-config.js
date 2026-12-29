import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { fail, requireBoolean, requireRecord } from "../../../domain/configuration/config-validation.js"

export function validateClassicSpotGridConfiguration(config) {
  const strategy = config.strategies[StrategyId.CLASSIC_SPOT_GRID]
  if (strategy === undefined) { return }
  const path = `strategies.${StrategyId.CLASSIC_SPOT_GRID}`
  requireRecord({ value: strategy, path })
  for (const key of Object.keys(strategy)) {
    if (key !== "enabled" && key !== "pairs") {
      fail({ path: `${path}.${key}`, expectation: "only enabled and pairs are supported" })
    }
  }
  requireBoolean({ value: strategy.enabled, path: `${path}.enabled` })
  if (strategy.enabled) {
    fail({ path: `${path}.enabled`, expectation: "Classic Spot Grid remains disabled until runtime execution-route, persistence/recovery, and shutdown acceptance are complete" })
  }
  requireRecord({ value: strategy.pairs, path: `${path}.pairs` })
  if (Object.keys(strategy.pairs).length !== 0) {
    fail({ path: `${path}.pairs`, expectation: "no markets may be configured until the complete Harvester runtime is accepted" })
  }
}
