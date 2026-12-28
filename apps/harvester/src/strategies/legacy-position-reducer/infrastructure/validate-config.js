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
  requireNumber({ value: pair.orderQuantity,
    path: `${pairPath}.orderQuantity`,
    min: 0,
    exclusiveMin: true })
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
  requireNumber({ value: pair.makerPercent,
    path: `${pairPath}.makerPercent`,
    min: 0,
    max: 100,
    exclusiveMax: true })
  requireNumber({ value: pair.takerPercent,
    path: `${pairPath}.takerPercent`,
    min: 0,
    max: 100,
    exclusiveMax: true })
  requireNumber({ value: pair.investment,
    path: `${pairPath}.investment`,
    min: 0,
    exclusiveMin: true })
}

function validateLegacyPosition({ pair,
  pairPath }) {
  requireRecord({ value: pair.legacyPosition,
    path: `${pairPath}.legacyPosition` })
  requireNumber({ value: pair.legacyPosition.invested,
    path: `${pairPath}.legacyPosition.invested`,
    min: 0,
    exclusiveMin: true })
  requireNumber({ value: pair.legacyPosition.quantity,
    path: `${pairPath}.legacyPosition.quantity`,
    min: 0,
    exclusiveMin: true })
  requireNumber({ value: pair.sellQuantity,
    path: `${pairPath}.sellQuantity`,
    min: 0 })
  if (pair.sellQuantity > pair.legacyPosition.quantity) {
    fail({
      path: `${pairPath}.sellQuantity`,
      expectation: "no greater than the explicitly authorized original legacy quantity",
    })
  }
}

function validatePairPrecision({ pair,
  pairPath }) {
  requirePrecision({ value: pair.pricePrecision,
    path: `${pairPath}.pricePrecision` })
  requirePrecision({ value: pair.quantityPrecision,
    path: `${pairPath}.quantityPrecision` })
}

function validatePair({ symbol,
  pair }) {
  const pairPath = `strategies.${StrategyId.LEGACY_POSITION_REDUCER}.pairs.${symbol}`
  validatePairIdentity({ symbol,
    pair,
    pairPath })
  validatePairTradingSettings({ pair,
    pairPath })
  validateLegacyPosition({ pair,
    pairPath })
  validatePairPrecision({ pair,
    pairPath })
}

export function validateLegacyPositionReducerConfiguration(config) {
  const strategy = config.strategies[StrategyId.LEGACY_POSITION_REDUCER]
  if (strategy === undefined) {
    return
  }
  const path = `strategies.${StrategyId.LEGACY_POSITION_REDUCER}`
  requireRecord({ value: strategy,
    path })
  for (const key of Object.keys(strategy)) {
    if (key !== "enabled" && key !== "pairs") {
      fail({ path: `${path}.${key}`,
        expectation: "only enabled and pairs are supported" })
    }
  }
  requireBoolean({ value: strategy.enabled,
    path: `${path}.enabled` })
  requireRecord({ value: strategy.pairs,
    path: `${path}.pairs` })
  const pairs = Object.entries(strategy.pairs)
  if (strategy.enabled && pairs.length === 0) {
    fail({ path: `${path}.pairs`,
      expectation: "at least one explicitly authorized market when LPR is enabled" })
  }
  for (const [symbol, pair] of pairs) {
    validatePair({ symbol,
      pair })
  }
  if (strategy.enabled && !pairs.some(([, pair]) => pair.enabled)) {
    fail({ path: `${path}.pairs`,
      expectation: "at least one enabled Legacy Position Reducer market" })
  }
}
