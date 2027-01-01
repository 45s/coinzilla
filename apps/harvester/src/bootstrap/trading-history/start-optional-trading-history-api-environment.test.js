import assert from "node:assert/strict"
import test from "node:test"

import { createHarvesterStrategyConfigValidators } from "../create-harvester-strategy-config-validators.js"
import { applyHarvesterComponentEnvironmentOverrides } from "../config/apply-harvester-component-environment-overrides.js"
import { startOptionalTradingHistoryApi } from "./start-optional-trading-history-api.js"
import { loadAppConfig } from "../../infrastructure/config/load-app-config.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"

test("HARVESTER_SU_API_ENABLED=false prevents the shared UI API and its persistence preparation", async () => {
  const env = {
    TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
    TELEGRAM_USER_ID: "123456789",
    HARVESTER_SU_API_ENABLED: "false",
  }
  const appConfig = await loadAppConfig({
    env,
    transformConfig: (config) => applyHarvesterComponentEnvironmentOverrides({
      config,
      env,
    }),
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
  })
  let apiStartCount = 0
  let ledgerPreparationCount = 0
  let runtimeStopCount = 0
  const logs = []

  await startOptionalTradingHistoryApi({
    options: {
      env,
      logger: { info: (record) => logs.push(record) },
      startTradingHistoryApi: async () => {
        apiStartCount += 1
        return { close: async () => {} }
      },
    },
    resources: { appConfig },
    runtime: {
      stop: () => {
        runtimeStopCount += 1
      },
    },
    prepareLedgerPersistence: async () => {
      ledgerPreparationCount += 1
      return { close: async () => {} }
    },
  })

  assert.equal(appConfig.components.tradingHistoryApi.enabled, false,
    "The environment override must disable the shared UI API component in the validated config.")
  assert.equal(apiStartCount, 0,
    "The System UI API listener and all of its HTTP/WebSocket routes must not start.")
  assert.equal(ledgerPreparationCount, 0,
    "Disabling the UI API must not prepare its API-only persistence dependencies.")
  assert.equal(runtimeStopCount, 0,
    "Disabling the UI API must not stop or otherwise alter the Harvester trading runtime.")
  assert.match(logs[0]?.message ?? "", /disabled by app configuration/i,
    "The disabled API state must be explicit in startup diagnostics.")
})
