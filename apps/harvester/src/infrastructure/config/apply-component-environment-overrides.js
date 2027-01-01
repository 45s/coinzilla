import { SystemCustomError } from "@coinzilla/utils"
import { StrategyId } from "../../shared/domain/strategy-ids.js"

const STRATEGY_SWITCHES = Object.freeze([
  Object.freeze({
    setting: "HARVESTER_GRID_ENABLED",
    strategyId: StrategyId.GRID,
  }),
  Object.freeze({
    setting: "HARVESTER_LPR_ENABLED",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  }),
  Object.freeze({
    setting: "HARVESTER_CG_CONSERVATIVE_ENABLED",
    strategyId: StrategyId.COIN_GRABBER,
    mode: "conservative",
  }),
  Object.freeze({
    setting: "HARVESTER_CG_AGGRESSIVE_ENABLED",
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }),
])

const API_SWITCH = "HARVESTER_SU_API_ENABLED"
const YOUTUBE_MANAGER_SWITCH = "HARVESTER_YOUTUBE_MANAGER_ENABLED"

export class HarvesterComponentConfigurationError extends SystemCustomError {
  constructor({ setting, actual } = {}) {
    super(`Invalid Harvester component setting ${setting}: expected exactly "true" or "false".`, {
      code: "HARVESTER_COMPONENT_CONFIGURATION_INVALID",
      context: {
        setting,
        expected: 'exactly "true" or "false"',
        actualType: typeof actual,
      },
    })
  }
}

export function resolveOptionalComponentEnvironmentSwitch({ env, setting } = {}) {
  const value = env?.[setting]
  if (value === undefined || value === "") {
    return undefined
  }
  if (value === "true") {
    return true
  }
  if (value === "false") {
    return false
  }
  throw new HarvesterComponentConfigurationError({
    setting,
    actual: value,
  })
}

function disableStrategy({ strategy, setting, mode } = {}) {
  if (!strategy || typeof strategy !== "object" || Array.isArray(strategy)) {
    throw new HarvesterComponentConfigurationError({
      setting,
      actual: "owning strategy configuration is missing",
    })
  }
  if (!mode) {
    return {
      ...strategy,
      enabled: false,
    }
  }
  const settings = strategy.settings ?? {}
  return {
    ...strategy,
    enabled: false,
    settings: {
      ...settings,
      [mode]: {
        ...(settings[mode] ?? {}),
        enabled: false,
      },
    },
  }
}

function applyStrategyEnvironmentOverrides({ strategies, env } = {}) {
  const resolvedStrategies = { ...strategies }
  for (const { setting, strategyId, mode } of STRATEGY_SWITCHES) {
    if (resolveOptionalComponentEnvironmentSwitch({
      env,
      setting,
    }) !== false) {
      continue
    }
    resolvedStrategies[strategyId] = disableStrategy({
      strategy: resolvedStrategies[strategyId],
      setting,
      mode,
    })
  }
  return resolvedStrategies
}

function resolveComponentOverrides({ config, env } = {}) {
  resolveOptionalComponentEnvironmentSwitch({
    env,
    setting: YOUTUBE_MANAGER_SWITCH,
  })
  const apiEnabled = resolveOptionalComponentEnvironmentSwitch({
    env,
    setting: API_SWITCH,
  })
  if (apiEnabled !== false) {
    return config.components
  }
  return {
    ...(config.components ?? {}),
    tradingHistoryApi: {
      ...(config.components?.tradingHistoryApi ?? {}),
      enabled: false,
    },
  }
}

/**
 * Apply disable-only deployment switches before metadata resolution and app-config validation.
 * A true value permits the owning configuration; it never enables a config-disabled component.
 */
export function applyHarvesterComponentEnvironmentOverrides({ config, env = process.env } = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("config must be an application configuration object")
  }
  const strategies = applyStrategyEnvironmentOverrides({
    strategies: config.strategies ?? {},
    env,
  })
  const components = resolveComponentOverrides({
    config,
    env,
  })
  return {
    ...config,
    strategies,
    ...(components === undefined ? {} : { components }),
  }
}
