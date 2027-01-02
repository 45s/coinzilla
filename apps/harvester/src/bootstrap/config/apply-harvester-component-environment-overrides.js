import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import {
  OptionalComponentEnvironmentConfigurationError,
  resolveOptionalComponentEnvironmentSwitch,
} from "../../shared/infrastructure/resolve-optional-component-environment-switch.js"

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

function disableStrategy({ strategy, setting, mode } = {}) {
  if (!strategy || typeof strategy !== "object" || Array.isArray(strategy)) {
    throw new OptionalComponentEnvironmentConfigurationError({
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
  const disabledStrategyIds = new Set()
  for (const { setting, strategyId, mode } of STRATEGY_SWITCHES) {
    if (resolveOptionalComponentEnvironmentSwitch({
      env,
      setting,
    }) !== false) {
      continue
    }
    disabledStrategyIds.add(strategyId)
    resolvedStrategies[strategyId] = disableStrategy({
      strategy: resolvedStrategies[strategyId],
      setting,
      mode,
    })
  }
  return {
    strategies: resolvedStrategies,
    disabledStrategyIds,
  }
}

function removeEnvironmentDisabledExecutionRoutes({ executionRouting, disabledStrategyIds } = {}) {
  if (disabledStrategyIds.size === 0 ||
      !executionRouting ||
      typeof executionRouting !== "object" ||
      Array.isArray(executionRouting) ||
      !Array.isArray(executionRouting.routes)) {
    return executionRouting
  }
  const routes = executionRouting.routes.filter((route) => {
    if (!route || typeof route !== "object" || Array.isArray(route) ||
        typeof route.strategyId !== "string") {
      return true
    }
    let strategyId
    try {
      strategyId = normalizeStrategyId({ strategyId: route.strategyId })
    } catch {
      return true
    }
    return !disabledStrategyIds.has(strategyId)
  })
  return routes.length === executionRouting.routes.length
    ? executionRouting
    : {
      ...executionRouting,
      routes,
    }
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
  const strategyOverrides = applyStrategyEnvironmentOverrides({
    strategies: config.strategies ?? {},
    env,
  })
  const components = resolveComponentOverrides({
    config,
    env,
  })
  const executionRouting = removeEnvironmentDisabledExecutionRoutes({
    executionRouting: config.executionRouting,
    disabledStrategyIds: strategyOverrides.disabledStrategyIds,
  })
  return {
    ...config,
    strategies: strategyOverrides.strategies,
    ...(executionRouting === config.executionRouting ? {} : { executionRouting }),
    ...(components === undefined ? {} : { components }),
  }
}
