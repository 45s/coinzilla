import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "../../config/index.js"
import { validateAppConfig } from "./app-config.js"
import { StrategyId } from "./strategies/strategy-ids.js"

test("enables Legacy Position Reducer in the default application configuration", () => {
  assert.equal(
    appConfig.strategies.[StrategyId.LEGACY_POSITION_REDUCER]?.enabled,
    true,
    "LPR must be enabled by default while each market remains independently authorized and environment-scoped.",
  )
})


function createEnabledLegacyPositionReducerConfig() {
  const config = structuredClone(appConfig)
  for (const pair of Object.values(config.strategies.CG_coinGrabber.pairs)) {
    pair.pricePrecision = 3
    pair.quantityPrecision = 2
  }
  config.strategies.[StrategyId.LEGACY_POSITION_REDUCER] = {
    enabled: true,
    pairs: {
      ZROUSDT: {
        enabled: true,
        tradingEnvironment: "testnet",
        enableVolatilityProtection: true,
        investment: 100,
        orderQuantity: 5,
        sellQuantity: 0.01,
        minProfit: 0.01,
        priceStepPercent: 0.05,
        makerPercent: 0,
        takerPercent: 0.1,
        legacyPosition: {
          invested: 100,
          quantity: 50,
        },
        pricePrecision: 3,
        quantityPrecision: 1,
      },
    },
  }
  return config
}

test("validates explicit LPR legacy authorization and per-market trading configuration", () => {
  const config = createEnabledLegacyPositionReducerConfig()
  assert.equal(validateAppConfig(config), config)
})

test("rejects enabled LPR without a configured market and explicit legacy basis", () => {
  const noPairs = createEnabledLegacyPositionReducerConfig()
  noPairs.strategies.[StrategyId.LEGACY_POSITION_REDUCER].pairs = {}
  assert.throws(
    () => validateAppConfig(noPairs),
    /[StrategyId.LEGACY_POSITION_REDUCER].*pairs|Legacy Position Reducer.*pair/i,
    "Enabled LPR must not start without an explicitly configured market.",
  )

  const noLegacyBasis = createEnabledLegacyPositionReducerConfig()
  delete noLegacyBasis.strategies.[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.legacyPosition
  assert.throws(
    () => validateAppConfig(noLegacyBasis),
    /legacyPosition/i,
    "LPR must not infer legacy ownership or historical cost from wallet balances.",
  )
})

test("rejects LPR legacy SELL authorization larger than the declared original quantity", () => {
  const config = createEnabledLegacyPositionReducerConfig()
  config.strategies.[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.sellQuantity = 51
  assert.throws(
    () => validateAppConfig(config),
    /sellQuantity.*legacy.*quantity/i,
  )
})
