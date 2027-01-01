import {
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { normalizeFeeConfiguration } from "../../../shared/domain/financial-configuration.js"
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
  "investmentLimit",
  "fees",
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

function validateGridBroker({
  pair,
  path,
}) {
  if (pair.broker !== BROKER_IDS.BINANCE) {
    fail({
      path: `${path}.broker`,
      expectation: "the configured Binance broker",
    })
  }
}

function validateGridNumericFields({
  pair,
  path,
}) {
  for (const field of [
    "levels",
    "pricePrecision",
    "quantityPrecision",
  ]) {
    if (!Number.isFinite(pair[field])) {
      fail({
        path: `${path}.${field}`,
        expectation: "a finite number",
      })
    }
  }
}

function validateGridPriceRange({
  pair,
  path,
}) {
  for (const field of ["minRangePrice", "maxRangePrice"]) {
    if (typeof pair[field] !== "string") {
      fail({
        path: `${path}.${field}`,
        expectation: "an exact decimal string",
      })
    }
    try {
      assertDecimalString({
        value: pair[field],
        field: `${path}.${field}`,
      })
    } catch {
      fail({
        path: `${path}.${field}`,
        expectation: "a valid exact decimal string",
      })
    }
  }
  if (compareDecimal({
    left: pair.minRangePrice,
    right: "0",
  }) <= 0 ||
      compareDecimal({
        left: pair.maxRangePrice,
        right: pair.minRangePrice,
      }) <= 0) {
    fail({
      path,
      expectation: "a positive range where minRangePrice is below maxRangePrice",
    })
  }
}

function validateGridLevelCount({
  pair,
  path,
}) {
  if (!Number.isInteger(pair.levels) || pair.levels < 1) {
    fail({
      path,
      expectation: "a positive level count",
    })
  }
}

function validateGridPrecision({
  pair,
  path,
}) {
  for (const [field, label] of [
    ["pricePrecision", "price"],
    ["quantityPrecision", "quantity"],
  ]) {
    if (!Number.isInteger(pair[field]) || pair[field] < 0 || pair[field] > 100) {
      fail({
        path: `${path}.${field}`,
        expectation: `an integer from 0 to 100 exchange ${label} precision from token specifications`,
      })
    }
  }
}

function validateGridInvestmentLimit({
  pair,
  path,
}) {
  const fieldPath = `${path}.investmentLimit`
  if (typeof pair.investmentLimit !== "string") {
    fail({
      path: fieldPath,
      expectation: "an exact total quote-asset investmentLimit decimal string",
    })
  }
  try {
    assertDecimalString({
      value: pair.investmentLimit,
      field: fieldPath,
    })
  } catch {
    fail({
      path: fieldPath,
      expectation: "a valid exact total quote-asset investmentLimit decimal string",
    })
  }
  if (compareDecimal({
    left: pair.investmentLimit,
    right: "0",
  }) <= 0) {
    fail({
      path: fieldPath,
      expectation: "a positive total quote-asset investmentLimit",
    })
  }
}

function validateGridFees({
  pair,
  path,
}) {
  try {
    normalizeFeeConfiguration(pair.fees)
  } catch (cause) {
    fail({
      path: `${path}.fees`,
      expectation: cause.message,
      cause,
    })
  }
}
function validateGridPairNumbers({
  pair,
  path,
}) {
  validateGridBroker({
    pair,
    path,
  })
  validateGridNumericFields({
    pair,
    path,
  })
  validateGridPriceRange({
    pair,
    path,
  })
  validateGridLevelCount({
    pair,
    path,
  })
  validateGridPrecision({
    pair,
    path,
  })
  validateGridInvestmentLimit({
    pair,
    path,
  })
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

function validateGridPair({
  pair,
  path,
}) {
  validateGridPairShape({
    pair,
    path,
  })
  if (pair.enabled !== true) {
    return
  }
  validateGridFees({
    pair,
    path,
  })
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
    path,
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
