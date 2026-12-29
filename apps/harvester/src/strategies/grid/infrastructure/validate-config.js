import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "../../../domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import {
  fail,
  requireBoolean,
  requireRecord,
} from "../../../domain/configuration/config-validation.js"

const GRID_PAIR_FIELDS = new Set([
  "enabled",
  "broker",
  "tradingEnvironment",
  "minRangePrice",
  "maxRangePrice",
  "levels",
  "amount",
  "makerFee",
  "takerFee",
  "precision",
  "pricePrecision",
  "quantityPrecision",
  "enableVolatilityProtection",
  "externalOrdersPolicy",
])

function validateGridPairShape({
    pair,
    path,
  }) {
  requireRecord({
    value: pair,
    path,
  })
  for (const key of Object.keys(pair)) {
    if (!GRID_PAIR_FIELDS.has(key)) {
      fail({
        path: `${path}.${key}`,
        expectation: "a supported Grid market setting",
      })
    }
  }
  requireBoolean({
    value: pair.enabled,
    path: `${path}.enabled`,
  })
  const supportedEnvironments = [
    TRADING_ENVIRONMENTS.TESTNET,
    TRADING_ENVIRONMENTS.LIVE,
    TRADING_ENVIRONMENTS.BOTH,
  ]
  if (!supportedEnvironments.includes(pair.tradingEnvironment)) {
    fail({
      path: `${path}.tradingEnvironment`,
      expectation: "testnet, live, or both",
    })
  }
}

function validateGridPairNumbers({
    pair,
    path,
  }) {
  if (pair.broker !== BROKER_IDS.BINANCE) {
    fail({
      path: `${path}.broker`,
      expectation: "the configured Binance broker",
    })
  }
  const requiredNumbers = [
    "minRangePrice",
    "maxRangePrice",
    "levels",
    "amount",
    "makerFee",
    "takerFee",
    "precision",
    "pricePrecision",
    "quantityPrecision",
  ]
  for (const field of requiredNumbers) {
    if (!Number.isFinite(pair[field])) {
      fail({
        path: `${path}.${field}`,
        expectation: "a finite number",
      })
    }
  }
  if (pair.minRangePrice <= 0 || pair.maxRangePrice <= pair.minRangePrice) {
    fail({
      path,
      expectation: "a positive range where minRangePrice is below maxRangePrice",
    })
  }
  if (!Number.isInteger(pair.levels) || pair.levels < 1 || pair.amount <= 0) {
    fail({
      path,
      expectation: "a positive level count and quote amount",
    })
  }
  if (!Number.isInteger(pair.precision) || pair.precision < 1) {
    fail({
      path: `${path}.precision`,
      expectation: "a positive integer price precision",
    })
  }
  if (!Number.isInteger(pair.pricePrecision) || pair.pricePrecision < 0) {
    fail({
      path: `${path}.pricePrecision`,
      expectation: "a non-negative integer exchange price precision from token specifications",
    })
  }
  if (!Number.isInteger(pair.quantityPrecision) || pair.quantityPrecision < 0) {
    fail({
      path: `${path}.quantityPrecision`,
      expectation: "a non-negative integer exchange quantity precision from token specifications",
    })
  }
}

function validateGridPairPolicies({
    pair,
    path,
  }) {
  if (pair.enableVolatilityProtection !== undefined) {
    requireBoolean({
      value: pair.enableVolatilityProtection,
      path: `${path}.enableVolatilityProtection`,
    })
  }
  if (pair.externalOrdersPolicy !== undefined &&
      !Object.values(EXTERNAL_ORDERS_POLICIES).includes(pair.externalOrdersPolicy)) {
    fail({
      path: `${path}.externalOrdersPolicy`,
      expectation: "ignore or block",
    })
  }
}

function validateGridPair({ pair, path }) {
  validateGridPairShape({
    pair,
    path,
  })
  if (pair.enabled !== true) {
    return
  }
  validateGridPairNumbers({
    pair,
    path,
  })
  validateGridPairPolicies({
    pair,
    path,
  })
}

export function validateGridConfiguration(config) {
  const strategy = config.strategies[StrategyId.GRID]
  if (strategy === undefined) {
    return
  }
  const path = `strategies.${StrategyId.GRID}`
  requireRecord({
    value: strategy,
    path,
  })
  for (const key of Object.keys(strategy)) {
    if (key !== "enabled" && key !== "pairs") {
      fail({
        path: `${path}.${key}`,
        expectation: "only enabled and pairs are supported",
      })
    }
  }
  requireBoolean({
    value: strategy.enabled,
    path: `${path}.enabled`,
  })
  requireRecord({
    value: strategy.pairs,
    path: `${path}.pairs`,
  })
  const enabledPairs = Object.entries(strategy.pairs)
    .filter(([, pair]) => pair?.enabled === true)
  for (const [symbol, pair] of Object.entries(strategy.pairs)) {
    validateGridPair({
      pair,
      path: `${path}.pairs.${symbol}`,
    })
  }
  if (strategy.enabled && enabledPairs.length === 0) {
    fail({
      path: `${path}.pairs`,
      expectation: "at least one explicitly enabled Grid market",
    })
  }
  if (!strategy.enabled && enabledPairs.length > 0) {
    fail({
      path: `${path}.enabled`,
      expectation: "true when one or more Grid markets are enabled",
    })
  }
}
