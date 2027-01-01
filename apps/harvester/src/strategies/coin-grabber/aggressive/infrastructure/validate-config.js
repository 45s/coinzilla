import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { fail, requireBoolean, requireRecord } from "../../../../domain/configuration/config-validation.js"

export function validateAggressiveConfiguration(config) {
  const conservative = config.strategies.CG_coinGrabber
  if (conservative.enabled === true) {
    requireRecord({
      value: conservative.settings?.aggressive,
      path: "strategies.CG_coinGrabber.settings.aggressive",
    })
    requireBoolean({
      value: conservative.settings.aggressive.enabled,
      path: "strategies.CG_coinGrabber.settings.aggressive.enabled",
    })
    if (conservative.settings.aggressive.enabled) {
      fail({
        path: "strategies.CG_coinGrabber.settings.aggressive.enabled",
        expectation: "Aggressive strategy is deferred and must remain disabled",
      })
    }
  }

  const strategy = config.strategies[StrategyId.COIN_GRABBER_AGGRESSIVE]
  if (strategy === undefined) {
    return
  }
  const path = `strategies.${StrategyId.COIN_GRABBER_AGGRESSIVE}`
  requireRecord({ value: strategy,
    path })
  for (const key of Object.keys(strategy)) {
    if (key !== "enabled" && key !== "pairs") {
      fail({ path: `${path}.${key}`,
        expectation: "only enabled and pairs are supported" })
    }
  }
  requireBoolean({ value: strategy.enabled,
    path: `${path}.enabled` })
  requireRecord({ value: strategy.pairs,
    path: `${path}.pairs` })
  if (!strategy.enabled) {
    return
  }
  if (strategy.enabled) {
    fail({
      path: `${path}.enabled`,
      expectation: "GC-aggressive remains disabled until its independent order lifecycle and recovery runtime are accepted",
    })
  }
  if (Object.keys(strategy.pairs).length !== 0) {
    fail({
      path: `${path}.pairs`,
      expectation: "no markets may be configured until the independent GC-aggressive runtime is accepted",
    })
  }
}
