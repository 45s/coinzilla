import assert from "node:assert/strict"
import test from "node:test"
import { legacyPositionReducerPairs } from "../../legacy-position-reducer.js"
import { loadAppConfig } from "../../src/infrastructure/config/load-app-config.js"
import { TRADING_ENVIRONMENTS } from "../../src/domain/trading-environment.js"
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
  assert.equal(pair.pricePrecision, 6, "LINEAUSDT price precision must resolve from its TESTNET tick size.")
  assert.equal(pair.quantityPrecision, 0, "LINEAUSDT quantity precision must resolve from its TESTNET step size.")
})
