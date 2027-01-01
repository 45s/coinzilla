import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "../index.js"
import { legacyPositionReducerPairs } from "../../legacy-position-reducer.js"
import { loadAppConfig } from "../../src/infrastructure/config/load-app-config.js"
import { TRADING_ENVIRONMENTS } from "../../src/domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../src/domain/external-orders-policy.js"
import { BROKER_IDS } from "../../src/shared/domain/broker-identifiers.js"
import { validateAppConfig } from "../../src/infrastructure/config/app-config.js"
import { createHarvesterStrategyConfigValidators } from "../../src/bootstrap/create-harvester-strategy-config-validators.js"

const strategyConfigValidators = createHarvesterStrategyConfigValidators()
const validateConfig = (config) => validateAppConfig({
  config,
  strategyConfigValidators,
})
const loadConfig = (options = {}) => loadAppConfig({
  ...options,
  strategyConfigValidators,
})
import { StrategyId } from "../../src/shared/domain/strategy-ids.js"
import { LEGACY_POSITION_REDUCER_CONFIG } from "./legacy-position-reducer.js"

test("enables Legacy Position Reducer in the default application configuration", () => {
  assert.equal(
    LEGACY_POSITION_REDUCER_CONFIG.enabled,
    true,
    "The default runtime must enable the implemented Legacy Position Reducer strategy.",
  )
})

test("configures IGNORE external-order policy explicitly for every LPR market", async () => {
  for (const [symbol, pair] of Object.entries(legacyPositionReducerPairs)) {
    assert.equal(
      pair.externalOrdersPolicy,
      EXTERNAL_ORDERS_POLICIES.IGNORE,
      `${symbol} must explicitly ignore external orders, matching the Conservative market policy.`,
    );
  }
  const config = await loadConfig();
  for (const [symbol, pair] of Object.entries(config.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs)) {
    assert.equal(
      pair.externalOrdersPolicy,
      EXTERNAL_ORDERS_POLICIES.IGNORE,
      `${symbol} must retain explicit IGNORE in effective runtime configuration.`,
    );
  }
});

test("declares the approved LINEAUSDT Legacy Position Reducer configuration and resolves TESTNET precision", async () => {
  assert.deepEqual(
    legacyPositionReducerPairs.LINEAUSDT,
    {
      enabled: true,
      broker: BROKER_IDS.BINANCE,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
      enableVolatilityProtection: false,
      externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
      legacyPosition: {
        invested: 400,
        quantity: 25000,
      },
      sellQuantity: 10,
      investmentLimit: "100",
      orderQuantity: "7000",
      minProfit: 0.01,
      priceStepPercent: 0.5,
      fees: {
        makerRate: "0.001",
        takerRate: "0.001"
      },
    },
    "LINEAUSDT must match the operator-approved Legacy Position Reducer settings exactly.",
  )
  assert.equal(
    LEGACY_POSITION_REDUCER_CONFIG.enabled,
    true,
    "The authorized LINEAUSDT TESTNET market must be active under the enabled LPR strategy.",
  )

  const config = await loadConfig()
  const pair = config.strategies["legacy-position-reducer"].pairs.LINEAUSDT
  assert.equal(pair.pricePrecision, 6, "LINEAUSDT price precision must resolve from its TESTNET tick size.")
  assert.equal(pair.quantityPrecision, 0, "LINEAUSDT quantity precision must resolve from its TESTNET step size.")
})

function createEnabledLegacyPositionReducerConfig() {
  const config = structuredClone(appConfig)
  config.strategies[StrategyId.GRID] = {
    enabled: false,
    pairs: {},
  }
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
        investmentLimit: "100",
        orderQuantity: "5",
        sellQuantity: 0.01,
        minProfit: 0.01,
        priceStepPercent: 0.05,
        fees: {
          makerRate: "0",
          takerRate: "0.001"
        },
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
  assert.equal(validateConfig(config), config)
})

test("rejects enabled LPR without a configured market and explicit legacy basis", () => {
  const noPairs = createEnabledLegacyPositionReducerConfig()
  noPairs.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs = {}
  assert.throws(
    () => validateConfig(noPairs),
    /legacy-position-reducer.*pairs|Legacy Position Reducer.*pair/i,
    "Enabled LPR must not start without an explicitly configured market.",
  )

  const noLegacyBasis = createEnabledLegacyPositionReducerConfig()
  delete noLegacyBasis.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.legacyPosition
  assert.throws(
    () => validateConfig(noLegacyBasis),
    /legacyPosition/i,
    "LPR must not infer legacy ownership or historical cost from wallet balances.",
  )
})

test("rejects LPR legacy SELL authorization larger than the declared original quantity", () => {
  const config = createEnabledLegacyPositionReducerConfig()
  config.strategies[StrategyId.LEGACY_POSITION_REDUCER].pairs.ZROUSDT.sellQuantity = 51
  assert.throws(
    () => validateConfig(config),
    /sellQuantity.*legacy.*quantity/i,
  )
})
