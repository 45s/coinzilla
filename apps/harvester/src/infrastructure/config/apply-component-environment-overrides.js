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

export class HarvesterComponentConfigurationError extends SystemCustomError {
  constructor({ setting, actual } = {}) {
    super(`Invalid Harvester component setting ${setting}: expected exactly "true" or "false".`, {
      code: "HARVESTER_COMPONENT_CONFIGURATION_INVALID",
      context: {
        setting,
        expected: 'exactly "true" or "false"',
        actual: typeof actual === "string" ? actual : String(actual),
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

/**
 * Apply disable-only deployment switches before metadata resolution and app-config validation.
 * A true value permits the owning configuration; it never enables a config-disabled component.
 */
export function applyHarvesterComponentEnvironmentOverrides({ config, env = process.env } = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("config must be an application configuration object")
  }

  const strategies = { ...(config.strategies ?? {}) }
  for (const { setting, strategyId, mode } of STRATEGY_SWITCHES) {
    if (resolveOptionalComponentEnvironmentSwitch({ env, setting }) !== false) {
      continue
    }
    const strategy = strategies[strategyId]
    if (!strategy || typeof strategy !== "object" || Array.isArray(strategy)) {
      throw new HarvesterComponentConfigurationError({
        setting,
        actual: "owning strategy configuration is missing",
      })
    }
    if (mode) {
      const settings = strategy.settings ?? {}
      strategies[strategyId] = {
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
    } else if (strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE) {
      strategies[strategyId] = {
        ...strategy,
        enabled: false,
      }
    } else {
      strategies[strategyId] = {
        ...strategy,
        enabled: false,
      }
    }
  }

  resolveOptionalComponentEnvironmentSwitch({
    env,
    setting: "HARVESTER_YOUTUBE_MANAGER_ENABLED",
  })

  const apiEnabled = resolveOptionalComponentEnvironmentSwitch({
    env,
    setting: API_SWITCH,
  })
  const components = apiEnabled === false
    ? {
      ...(config.components ?? {}),
      tradingHistoryApi: {
        ...(config.components?.tradingHistoryApi ?? {}),
        enabled: false,
      },
    }
    : config.components

  return {
    ...config,
    strategies,
    ...(components === undefined ? {} : { components }),
  }
}
