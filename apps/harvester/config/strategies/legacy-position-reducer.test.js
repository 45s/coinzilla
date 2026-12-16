import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "../index.js"
import { legacyPositionReducerPairs } from "../../legacy-position-reducer.js"
import { loadAppConfig } from "../../src/infrastructure/config/load-app-config.js"
import { TRADING_ENVIRONMENTS } from "../../src/domain/trading-environment.js"
import { validateAppConfig } from "../../src/domain/app-config.js"
import { StrategyId } from "../../src/shared/domain/strategy-ids.js"
import { LEGACY_POSITION_REDUCER_CONFIG } from "./legacy-position-reducer.js"

test("enables Legacy Position Reducer in the default application configuration", () => {
  assert.equal(
    LEGACY_POSITION_REDUCER_CONFIG.enabled,
    true,
    "The default runtime must enable the implemented Legacy Position Reducer strategy.",
  )
})

test("declares the approved LINEAUSDT Legacy Position Reducer configuration and resolves TESTNET precision", async () => {
  assert.deepEqual(
    legacyPositionReducerPairs.LINEAUSDT,
    {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
      enableVolatilityProtection: false,
      legacyPosition: {
        invested: 400,
        quantity: 25000,
      },
      sellQuantity: 10,
      investment: 100,
      orderQuantity: 7000,
      minProfit: 0.01,
      priceStepPercent: 0.5,
      makerPercent: 0.1,
      takerPercent: 0.1,
      thirdAssetFeeQuoteValue: "0",
    },
    "LINEAUSDT must match the operator-approved Legacy Position Reducer settings exactly.",
  )
  assert.equal(
    LEGACY_POSITION_REDUCER_CONFIG.enabled,
    true,
    "The authorized LINEAUSDT TESTNET market must be active under the enabled LPR strategy.",
  )

  const config = await loadAppConfig()
  const pair = config.strategies["legacy-position-reducer"].pairs.LINEAUSDT
  assert.equal(pair.thirdAssetFeeQuoteValue, "0", "LINEAUSDT fee valuation must survive config loading unchanged.")
  assert.equal(pair.pricePrecision, 6, "LINEAUSDT price precision must resolve from its TESTNET tick size.")
  assert.equal(pair.quantityPrecision, 0, "LINEAUSDT quantity precision must resolve from its TESTNET step size.")
})

function createEnabledLegacyPositionReducerConfig() {
  const config = structuredClone(appConfig)
  for (const pair of Object.values(config.strategies.CG_coinGrabber.pairs)) {
    pair.pricePrecision = 3
    pair.quantityPrecision = 2
  }
  config.strategies[StrategyId.LEGACY_POSITION_REDUCER] = {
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
        thirdAssetFeeQuoteValue: "0",
      },
    },
  }
  return config
}

test("declares explicit zero third-asset SELL fee valuation for every Binance LPR pair", () => {
  for (const [symbol, pair] of Object.entries(legacyPositionReducerPairs)) {
    assert.equal(
      pair.thirdAssetFeeQuoteValue,
      "0",
      `${symbol} must explicitly declare zero third-asset SELL fee valuation because Binance SELL fees default to QUOTE.`,
    )
  }
})

test("validates explicit LPR legacy authorization and per-market trading configuration", () => {
  const config = createEnabledLegacyPositionReducerConfig()
  assert.equal(validateAppConfig(config), config)
})

test("rejects LPR pair configuration when the required SELL planner fee input is missing or malformed", () => {
  const missing = createEnabledLegacyPositionReducerConfig()
  delete missing.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.thirdAssetFeeQuoteValue
  assert.throws(
    () => validateAppConfig(missing),
    /thirdAssetFeeQuoteValue.*non-negative decimal string/i,
    "A missing SELL planner input must fail during startup configuration validation.",
  )

  const malformed = createEnabledLegacyPositionReducerConfig()
  malformed.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.thirdAssetFeeQuoteValue = "not-a-decimal"
  assert.throws(
    () => validateAppConfig(malformed),
    /thirdAssetFeeQuoteValue.*non-negative decimal string/i,
    "A malformed SELL planner input must fail during startup configuration validation.",
  )
})

test("rejects enabled LPR without a configured market and explicit legacy basis", () => {
  const noPairs = createEnabledLegacyPositionReducerConfig()
  noPairs.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs = {}
  assert.throws(
    () => validateAppConfig(noPairs),
    /legacy-position-reducer.*pairs|Legacy Position Reducer.*pair/i,
    "Enabled LPR must not start without an explicitly configured market.",
  )

  const noLegacyBasis = createEnabledLegacyPositionReducerConfig()
  delete noLegacyBasis.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.legacyPosition
  assert.throws(
    () => validateAppConfig(noLegacyBasis),
    /legacyPosition/i,
    "LPR must not infer legacy ownership or historical cost from wallet balances.",
  )
})

test("rejects LPR legacy SELL authorization larger than the declared original quantity", () => {
  const config = createEnabledLegacyPositionReducerConfig()
  config.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.sellQuantity = 51
  assert.throws(
    () => validateAppConfig(config),
    /sellQuantity.*legacy.*quantity/i,
  )
})
