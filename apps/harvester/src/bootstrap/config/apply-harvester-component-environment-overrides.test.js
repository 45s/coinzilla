import assert from "node:assert/strict"
import test from "node:test"

import { applyHarvesterComponentEnvironmentOverrides } from "./apply-harvester-component-environment-overrides.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"

const config = Object.freeze({
  components: Object.freeze({
    tradingHistoryApi: Object.freeze({ enabled: true }),
  }),
  strategies: Object.freeze({
    [StrategyId.COIN_GRABBER]: Object.freeze({
      enabled: true,
      settings: Object.freeze({
        conservative: Object.freeze({ enabled: true }),
        aggressive: Object.freeze({ enabled: false }),
      }),
      pairs: Object.freeze({ DOGEUSDT: Object.freeze({ enabled: true }) }),
    }),
    [StrategyId.COIN_GRABBER_AGGRESSIVE]: Object.freeze({ enabled: false }),
    [StrategyId.LEGACY_POSITION_REDUCER]: Object.freeze({ enabled: true }),
    [StrategyId.GRID]: Object.freeze({ enabled: true }),
  }),
})

test("unset component switches preserve the owning app configuration", () => {
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config,
    env: {},
  })

  assert.equal(resolved.strategies[StrategyId.COIN_GRABBER].enabled, true)
  assert.equal(resolved.strategies[StrategyId.LEGACY_POSITION_REDUCER].enabled, true)
  assert.equal(resolved.strategies[StrategyId.GRID].enabled, true)
  assert.equal(resolved.components.tradingHistoryApi.enabled, true)
})

test("each strategy switch disables only its own strategy", () => {
  const cases = [
    ["HARVESTER_GRID_ENABLED", StrategyId.GRID],
    ["HARVESTER_LPR_ENABLED", StrategyId.LEGACY_POSITION_REDUCER],
    ["HARVESTER_CG_CONSERVATIVE_ENABLED", StrategyId.COIN_GRABBER],
    ["HARVESTER_CG_AGGRESSIVE_ENABLED", StrategyId.COIN_GRABBER_AGGRESSIVE],
  ]

  for (const [setting, strategyId] of cases) {
    const resolved = applyHarvesterComponentEnvironmentOverrides({
      config,
      env: { [setting]: "false" },
    })
    assert.equal(resolved.strategies[strategyId].enabled, false, `${setting} disables its strategy.`)
    if (setting === "HARVESTER_CG_CONSERVATIVE_ENABLED") {
      assert.equal(resolved.strategies[strategyId].settings.conservative.enabled, false)
    }
    for (const [, otherStrategyId] of cases) {
      if (otherStrategyId !== strategyId) {
        assert.equal(
          resolved.strategies[otherStrategyId].enabled,
          config.strategies[otherStrategyId].enabled,
          `${setting} must not change ${otherStrategyId}.`,
        )
      }
    }
  }
})

test("true never enables a strategy disabled by its owning configuration", () => {
  const cases = [
    ["HARVESTER_GRID_ENABLED", StrategyId.GRID],
    ["HARVESTER_LPR_ENABLED", StrategyId.LEGACY_POSITION_REDUCER],
    ["HARVESTER_CG_CONSERVATIVE_ENABLED", StrategyId.COIN_GRABBER],
    ["HARVESTER_CG_AGGRESSIVE_ENABLED", StrategyId.COIN_GRABBER_AGGRESSIVE],
  ]

  for (const [setting, strategyId] of cases) {
    const disabledConfig = {
      ...config,
      strategies: {
        ...config.strategies,
        [strategyId]: {
          ...config.strategies[strategyId],
          enabled: false,
        },
      },
    }
    const resolved = applyHarvesterComponentEnvironmentOverrides({
      config: disabledConfig,
      env: { [setting]: "true" },
    })

    assert.equal(resolved.strategies[strategyId].enabled, false,
      `${setting} must not force-enable a strategy disabled by its owning configuration.`)
  }
})

test("SU API switch disables only the shared UI-facing listener", () => {
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config,
    env: { HARVESTER_SU_API_ENABLED: "false" },
  })

  assert.equal(resolved.components.tradingHistoryApi.enabled, false)
  assert.equal(resolved.strategies[StrategyId.COIN_GRABBER].enabled, true)
  assert.equal(resolved.strategies[StrategyId.LEGACY_POSITION_REDUCER].enabled, true)
  assert.equal(resolved.strategies[StrategyId.GRID].enabled, true)
})

test("invalid component switch values fail with a stable configuration error", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config,
      env: { HARVESTER_LPR_ENABLED: "yes" },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_LPR_ENABLED",
  )
})

test("validates YouTube Manager switch before application startup", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config,
      env: { HARVESTER_YOUTUBE_MANAGER_ENABLED: "yes" },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_YOUTUBE_MANAGER_ENABLED",
  )
})

test("true does not force-enable the shared System UI API listener", () => {
  const disabledConfig = {
    ...config,
    components: {
      tradingHistoryApi: {
        enabled: false,
      },
    },
  }
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config: disabledConfig,
    env: { HARVESTER_SU_API_ENABLED: "true" },
  })

  assert.equal(resolved.components.tradingHistoryApi.enabled, false)
})

test("validates the YouTube Manager switch before configuration loading continues", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config,
      env: { HARVESTER_YOUTUBE_MANAGER_ENABLED: "yes" },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_YOUTUBE_MANAGER_ENABLED",
  )
})

test("an explicitly empty component switch preserves the owning configuration", () => {
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config,
    env: { HARVESTER_GRID_ENABLED: "" },
  })

  assert.equal(resolved.strategies[StrategyId.GRID].enabled, true)
})

test("removes explicit execution routes for environment-disabled strategies before provider routing", () => {
  const routes = [
    {
      strategyId: StrategyId.GRID,
      symbol: "HYPEUSDT",
      providerInstanceId: "binance-testnet",
    },
    {
      strategyId: "RS",
      symbol: "LINEAUSDT",
      providerInstanceId: "binance-testnet",
    },
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "DOGEUSDT",
      providerInstanceId: "binance-testnet",
    },
  ]
  const configured = {
    ...config,
    executionRouting: {
      routes,
    },
  }

  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config: configured,
    env: {
      HARVESTER_GRID_ENABLED: "false",
      HARVESTER_LPR_ENABLED: "false",
    },
  })

  assert.deepEqual(resolved.executionRouting.routes, [routes[2]])
  assert.deepEqual(configured.executionRouting.routes, routes,
    "Environment route filtering must not mutate the owning configuration.")
})

test("rejects invalid application configuration before applying environment switches", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config: null,
      env: {},
    }),
    /config must be an application configuration object/,
  )
})

test("fails closed when a disabled strategy has no owning configuration", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config: { strategies: {} },
      env: { HARVESTER_GRID_ENABLED: "false" },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_GRID_ENABLED",
  )
})

test("creates the conservative settings object when the owning config omits it", () => {
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config: {
      strategies: {
        [StrategyId.COIN_GRABBER]: {
          enabled: true,
        },
      },
    },
    env: { HARVESTER_CG_CONSERVATIVE_ENABLED: "false" },
  })

  assert.deepEqual(resolved.strategies[StrategyId.COIN_GRABBER].settings, {
    conservative: { enabled: false },
  })
})

test("leaves malformed execution-routing containers for downstream validation", () => {
  const malformedRouting = [
    undefined,
    "invalid",
    [],
    { routes: "invalid" },
  ]

  for (const executionRouting of malformedRouting) {
    const configured = {
      ...config,
      ...(executionRouting === undefined ? {} : { executionRouting }),
    }
    const resolved = applyHarvesterComponentEnvironmentOverrides({
      config: configured,
      env: { HARVESTER_GRID_ENABLED: "false" },
    })

    assert.equal(resolved.executionRouting, executionRouting)
  }
})

test("preserves malformed and unknown execution-route entries for downstream validation", () => {
  const routes = [
    null,
    "invalid",
    [],
    {},
    { strategyId: "" },
    { strategyId: "unknown-strategy" },
  ]
  const resolved = applyHarvesterComponentEnvironmentOverrides({
    config: {
      ...config,
      executionRouting: { routes },
    },
    env: { HARVESTER_GRID_ENABLED: "false" },
  })

  assert.deepEqual(resolved.executionRouting.routes, routes)
})
