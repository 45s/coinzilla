import assert from "node:assert/strict"
import test from "node:test"

import { loadAppConfig } from "../../infrastructure/config/load-app-config.js"
import { createHarvesterStrategyConfigValidators } from "../create-harvester-strategy-config-validators.js"
import { resolveHarvesterOptions } from "./resolve-harvester-options.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"

test("loads environment-disabled strategies before metadata resolution and composes an LPR-only provider", async () => {
  const env = {
    TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
    HARVESTER_CG_CONSERVATIVE_ENABLED: "false",
    HARVESTER_GRID_ENABLED: "false",
    HARVESTER_LPR_ENABLED: "true",
    HARVESTER_SU_API_ENABLED: "false",
  }
  const appConfig = await loadAppConfig({
    env,
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
  })

  assert.equal(appConfig.strategies[StrategyId.COIN_GRABBER].enabled, false,
    "The environment override must disable Conservative before strategy validation.")
  assert.equal(appConfig.strategies[StrategyId.GRID].enabled, false,
    "The Grid override must remain independently disabled.")
  assert.equal(appConfig.strategies[StrategyId.LEGACY_POSITION_REDUCER].enabled, true,
    "A true environment value must preserve the owning LPR configuration.")
  assert.equal(appConfig.components.tradingHistoryApi.enabled, false,
    "The SU API override must be applied to the validated effective application config.")

  const executionRoutes = ["LINEAUSDT", "ARBUSDT"].map((symbol) => ({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    symbol,
  }))
  const resolved = await resolveHarvesterOptions({
    appConfig,
    env,
    executionSymbols: executionRoutes.map((route) => route.symbol),
    executionRoutes,
    eventPublisher: { publish: () => ({ ok: true }) },
    logger: {},
  })

  assert.deepEqual(resolved.conservativePairs, {},
    "Disabled Conservative must not receive or resolve any execution markets.")
  assert.deepEqual(resolved.gridPairs, {},
    "Disabled Grid must not receive or resolve any execution markets.")
  assert.deepEqual(Object.keys(resolved.legacyPositionReducerPairs), ["LINEAUSDT", "ARBUSDT"],
    "The still-enabled LPR strategy must retain both explicit execution routes.")
  assert.deepEqual(resolved.marketSymbols, ["LINEAUSDT", "ARBUSDT"],
    "The effective provider market set must contain only the enabled LPR markets.")
  assert.deepEqual(resolved.executionRoutes, executionRoutes,
    "Execution routing must preserve the active LPR routes without disabled strategy routes.")
})

test("excludes disabled strategy markets when the provider supplies only a flat symbol list", async () => {
  const env = {
    TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
    HARVESTER_CG_CONSERVATIVE_ENABLED: "false",
    HARVESTER_GRID_ENABLED: "false",
    HARVESTER_LPR_ENABLED: "true",
  }
  const appConfig = await loadAppConfig({
    env,
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
  })
  const resolved = await resolveHarvesterOptions({
    appConfig,
    env,
    executionSymbols: ["HYPEUSDT", "LINEAUSDT", "ARBUSDT", "DOGEUSDT"],
    eventPublisher: { publish: () => ({ ok: true }) },
    logger: {},
  })

  assert.deepEqual(Object.keys(resolved.legacyPositionReducerPairs), ["LINEAUSDT", "ARBUSDT"],
    "Only markets owned by the enabled LPR strategy may survive flat-list filtering.")
  assert.deepEqual(resolved.marketSymbols, ["LINEAUSDT", "ARBUSDT"],
    "Disabled Grid and CG markets must not remain subscribed when no per-strategy routes are supplied.")
  assert.deepEqual(resolved.executionSymbols, ["LINEAUSDT", "ARBUSDT"],
    "The effective provider symbol list must be derived from enabled strategy markets.")
})

test("removes an explicitly disabled Grid route while preserving an enabled CG route", async () => {
  const env = {
    TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
    HARVESTER_GRID_ENABLED: "false",
    HARVESTER_CG_CONSERVATIVE_ENABLED: "true",
  }
  const appConfig = await loadAppConfig({
    env,
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
  })
  const executionRoutes = [
    {
      strategyId: StrategyId.GRID,
      symbol: "HYPEUSDT",
    },
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "DOGEUSDT",
    },
  ]
  const resolved = await resolveHarvesterOptions({
    appConfig,
    env,
    executionSymbols: ["HYPEUSDT", "DOGEUSDT"],
    executionRoutes,
    eventPublisher: { publish: () => ({ ok: true }) },
    logger: {},
  })

  assert.deepEqual(resolved.executionRoutes, [
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "DOGEUSDT",
    },
  ], "Only the enabled CG route may be passed to the provider runtime.")
  assert.deepEqual(resolved.gridPairs, {},
    "Disabled Grid must not resolve an execution pair.")
  assert.deepEqual(resolved.marketSymbols, ["DOGEUSDT"],
    "The disabled Grid market must not remain in provider market subscriptions.")
})

test("allows an API-only Harvester deployment when every strategy is disabled", async () => {
  const env = {
    TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
    HARVESTER_CG_CONSERVATIVE_ENABLED: "false",
    HARVESTER_CG_AGGRESSIVE_ENABLED: "false",
    HARVESTER_LPR_ENABLED: "false",
    HARVESTER_GRID_ENABLED: "false",
  }
  const appConfig = await loadAppConfig({
    env,
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
  })
  const resolved = await resolveHarvesterOptions({
    appConfig,
    env,
    executionSymbols: ["DOGEUSDT", "LINEAUSDT", "HYPEUSDT"],
    executionRoutes: [
      {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "DOGEUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "LINEAUSDT",
      },
      {
        strategyId: StrategyId.GRID,
        symbol: "HYPEUSDT",
      },
    ],
    eventPublisher: { publish: () => ({ ok: true }) },
    logger: {},
  })

  assert.deepEqual(resolved.marketSymbols, [],
    "A deployment with all strategies disabled must not subscribe to strategy markets.")
  assert.deepEqual(resolved.executionRoutes, [],
    "No disabled strategy route may reach a provider.")
  assert.deepEqual(resolved.executionSymbols, [],
    "An API-only deployment must have an empty strategy market set.")
})
