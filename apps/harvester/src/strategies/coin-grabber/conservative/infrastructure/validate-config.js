import { EXTERNAL_ORDERS_POLICIES } from "../../../../domain/external-orders-policy.js"
import { TRADING_ENVIRONMENTS } from "../../../../domain/trading-environment.js"
import { BROKER_IDS } from "../../../../shared/domain/broker-identifiers.js"
import {
  fail,
  requireBoolean,
  requireNumber,
  requirePrecision,
  requireRecord,
} from "../../../../domain/configuration/config-validation.js"

const TRADING_ENVIRONMENT_SET = new Set(Object.values(TRADING_ENVIRONMENTS))
const BROKER_ID_SET = new Set(Object.values(BROKER_IDS))

function validateStrategySettings(strategy) {
  const settingsPath = "strategies.CG_coinGrabber.settings"
  requireRecord({ value: strategy.settings,
    path: settingsPath })
  if (Object.hasOwn(strategy.settings, "recovery")) {
    fail({ path: `${settingsPath}.recovery`,
      expectation: "renamed to processRecovery" })
  }
  if (Object.hasOwn(strategy.settings, "minProfit")) {
    fail({ path: `${settingsPath}.minProfit`,
      expectation: "must be configured on each market pair" })
  }
  requireRecord({ value: strategy.settings.conservative,
    path: `${settingsPath}.conservative` })
  requireBoolean({ value: strategy.settings.conservative.enabled,
    path: `${settingsPath}.conservative.enabled` })
  if (!strategy.settings.conservative.enabled) {
    fail({ path: `${settingsPath}.conservative.enabled`,
      expectation: "Conservative must remain enabled" })
  }
  if (strategy.settings.processRecovery !== undefined) {
    requireRecord({ value: strategy.settings.processRecovery,
      path: `${settingsPath}.processRecovery` })
    requireBoolean({ value: strategy.settings.processRecovery.enabled,
      path: `${settingsPath}.processRecovery.enabled` })
    if (strategy.settings.processRecovery.enabled) {
      fail({ path: `${settingsPath}.processRecovery.enabled`,
        expectation: "process-restart recovery is deferred and must remain disabled" })
    }
  }
}

function validateStrategyPairIdentity({
    symbol,
    pair,
    path,
    pairPath,
  }) {
  if (!symbol.trim()) {
    fail({
      path,
      expectation: "non-empty pair symbols",
    })
  }
  requireRecord({
    value: pair,
    path: pairPath,
  })
  requireBoolean({
    value: pair.enabled,
    path: `${pairPath}.enabled`,
  })
  if (!TRADING_ENVIRONMENT_SET.has(pair.tradingEnvironment)) {
    fail({
      path: `${pairPath}.tradingEnvironment`,
      expectation: "testnet, live, or both",
    })
  }
  if (pair.broker !== undefined && !BROKER_ID_SET.has(pair.broker)) {
    fail({
      path: `${pairPath}.broker`,
      expectation: [...BROKER_ID_SET].join(" or "),
    })
  }
  requireBoolean({
    value: pair.enableVolatilityProtection,
    path: `${pairPath}.enableVolatilityProtection`,
  })
  if (
    pair.externalOrdersPolicy !== undefined &&
    !Object.values(EXTERNAL_ORDERS_POLICIES).includes(pair.externalOrdersPolicy)
  ) {
    fail({
      path: `${pairPath}.externalOrdersPolicy`,
      expectation: Object.values(EXTERNAL_ORDERS_POLICIES).join(" or "),
    })
  }
}

function validateStrategyPairAmounts({
    pair,
    pairPath,
  }) {
  requireNumber({
    value: pair.investment,
    path: `${pairPath}.investment`,
    min: 0,
    exclusiveMin: true,
  })
  requireNumber({
    value: pair.orderQuantity,
    path: `${pairPath}.orderQuantity`,
    min: 0,
    exclusiveMin: true,
  })
  requireNumber({
    value: pair.keepQuantity,
    path: `${pairPath}.keepQuantity`,
    min: 0,
  })
  requireNumber({
    value: pair.minProfit,
    path: `${pairPath}.minProfit`,
    min: 0.01,
  })
  requireNumber({
    value: pair.priceStepPercent,
    path: `${pairPath}.priceStepPercent`,
    min: 0,
    exclusiveMin: true,
    max: 100,
    exclusiveMax: true,
  })
  requirePrecision({
    value: pair.pricePrecision,
    path: `${pairPath}.pricePrecision`,
  })
  requirePrecision({
    value: pair.quantityPrecision,
    path: `${pairPath}.quantityPrecision`,
  })
  requireNumber({
    value: pair.makerPercent,
    path: `${pairPath}.makerPercent`,
    min: 0,
    max: 100,
    exclusiveMax: true,
  })
  requireNumber({
    value: pair.takerPercent,
    path: `${pairPath}.takerPercent`,
    min: 0,
    max: 100,
    exclusiveMax: true,
  })
}

function validateStrategyPair({
      symbol,
      pair,
      path,
    }) {
  const pairPath = `${path}.${symbol}`
  validateStrategyPairIdentity({
    symbol,
    pair,
    path,
    pairPath,
  })
  validateStrategyPairAmounts({
    pair,
    pairPath,
  })
}

function validateStrategyPairs(strategy) {
  const path = "strategies.CG_coinGrabber.pairs"
  requireRecord({
    value: strategy.pairs,
    path,
  })
  const pairs = Object.entries(strategy.pairs)
  if (pairs.length === 0) {
    fail({
      path,
      expectation: "at least one pair",
    })
  }
  for (const [symbol, pair] of pairs) {
    validateStrategyPair({
      symbol,
      pair,
      path,
    })
  }
}

export function validateConservativeConfiguration(config) {
  const strategy = config.strategies.CG_coinGrabber
  requireRecord({
    value: strategy,
    path: "strategies.CG_coinGrabber",
  })
  requireBoolean({
    value: strategy.enabled,
    path: "strategies.CG_coinGrabber.enabled",
  })
  if (!strategy.enabled) {
    fail({
      path: "strategies.CG_coinGrabber.enabled",
      expectation: "CG_coinGrabber must remain enabled",
    })
  }
  validateStrategySettings(strategy)
  validateStrategyPairs(strategy)
}

export function selectConservativePairsForTradingMode({ pairs,
  tradingMode } = {}) {
  if (tradingMode !== TRADING_ENVIRONMENTS.TESTNET && tradingMode !== TRADING_ENVIRONMENTS.LIVE) {
    fail({ path: "TRADING_MODE",
      expectation: "testnet or live" })
  }
  const path = "strategies.CG_coinGrabber.pairs"
  requireRecord({ value: pairs,
    path })
  const selectedPairs = {}
  for (const [symbol, pair] of Object.entries(pairs)) {
    const pairPath = `${path}.${symbol}`
    if (!symbol.trim()) {
      fail({ path,
        expectation: "non-empty pair symbols" })
    }
    requireRecord({ value: pair,
      path: pairPath })
    if (!TRADING_ENVIRONMENT_SET.has(pair.tradingEnvironment)) {
      fail({ path: `${pairPath}.tradingEnvironment`,
        expectation: "testnet, live, or both" })
    }
    if (pair.tradingEnvironment !== TRADING_ENVIRONMENTS.BOTH && pair.tradingEnvironment !== tradingMode) {
      continue
    }
    const runtimePair = { ...pair }
    delete runtimePair.tradingEnvironment
    selectedPairs[symbol] = runtimePair
  }
  return selectedPairs
}
