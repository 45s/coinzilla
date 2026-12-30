import { normalizeFinancialConfiguration } from "../../../shared/domain/financial-configuration.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import { TRADING_ENVIRONMENTS } from "../../../domain/trading-environment.js"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  fail,
  requireBoolean,
  requireNumber,
  requirePrecision,
  requireRecord,
} from "../../../domain/configuration/config-validation.js"

const TRADING_ENVIRONMENT_SET = new Set(Object.values(TRADING_ENVIRONMENTS))
const BROKER_ID_SET = new Set(Object.values(BROKER_IDS))

function validatePairIdentity({ symbol,
  pair,
  pairPath }) {
  if (!symbol.trim()) {
    fail({ path: "strategies.legacy-position-reducer.pairs",
      expectation: "non-empty pair symbols" })
  }
  requireRecord({ value: pair,
    path: pairPath })
  requireBoolean({ value: pair.enabled,
    path: `${pairPath}.enabled` })
  if (!TRADING_ENVIRONMENT_SET.has(pair.tradingEnvironment)) {
    fail({ path: `${pairPath}.tradingEnvironment`,
      expectation: "testnet, live, or both" })
  }
  if (pair.broker !== undefined && !BROKER_ID_SET.has(pair.broker)) {
    fail({
      path: `${pairPath}.broker`,
      expectation: [...BROKER_ID_SET].join(" or "),
    })
  }
  requireBoolean({ value: pair.enableVolatilityProtection,
    path: `${pairPath}.enableVolatilityProtection` })
  if (pair.externalOrdersPolicy !== undefined &&
      !Object.values(EXTERNAL_ORDERS_POLICIES).includes(pair.externalOrdersPolicy)) {
    fail({
      path: `${pairPath}.externalOrdersPolicy`,
      expectation: Object.values(EXTERNAL_ORDERS_POLICIES).join(" or "),
    })
  }
}

function validatePairTradingSettings({ pair,
  pairPath }) {
  try {
    normalizeFinancialConfiguration(pair)
  } catch (error) {
    fail({ path: pairPath, expectation: error.message })
  }
  requireNumber({ value: pair.minProfit,
    path: `${pairPath}.minProfit`,
    min: 0.01 })
  requireNumber({
    value: pair.priceStepPercent,
    path: `${pairPath}.priceStepPercent`,
    min: 0,
    exclusiveMin: true,
    max: 100,
    exclusiveMax: true,
  })
}

