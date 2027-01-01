import assert from "node:assert/strict"
import test from "node:test"

import { applyHarvesterComponentEnvironmentOverrides } from "./apply-component-environment-overrides.js"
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

test("rejects an explicitly empty component switch instead of treating it as unset", () => {
  assert.throws(
    () => applyHarvesterComponentEnvironmentOverrides({
      config,
      env: { HARVESTER_GRID_ENABLED: "" },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_GRID_ENABLED",
  )
})
