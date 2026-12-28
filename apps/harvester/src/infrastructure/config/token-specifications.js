import { compareDecimal, normalizeDecimalString } from "@coinzilla/utils"

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const isAssetCode = (value) => typeof value === "string" && /^[A-Z0-9]{1,20}$/.test(value)
const isMarketSymbol = (value) => typeof value === "string" && /^[A-Z0-9]{5,20}$/.test(value)

const tradingRuleTypes = new Set([
  "PRICE_INCREMENT",
  "MIN_PRICE",
  "MAX_PRICE",
  "QUANTITY_INCREMENT",
  "MIN_QUANTITY",
  "MAX_QUANTITY",
  "MIN_NOTIONAL",
  "MAX_NOTIONAL",
])
const tradingRuleStatuses = new Set(["SUPPORTED", "UNSUPPORTED", "DYNAMIC", "UNKNOWN"])

function validateTradingRule({ rule, rules, baseAsset, symbol }) {
  if (
    !isRecord(rule) ||
    !tradingRuleTypes.has(rule.type) ||
    rules.has(rule.type) ||
    !tradingRuleStatuses.has(rule.status)
  ) {
    throw new TypeError(
      `Token specification ${baseAsset}.${symbol} contains an invalid or duplicate trading rule`,
    )
  }
  if (rule.status === "SUPPORTED") {
    if (typeof rule.value !== "string") {
      throw new TypeError(`Supported ${rule.type} for ${symbol} must contain a decimal value`)
    }
    normalizeDecimalString({
      value: rule.value,
      allowNegative: false,
      field: `${symbol}.${rule.type}`,
    })
  } else if (Object.hasOwn(rule, "value")) {
    throw new TypeError(`Unsupported ${rule.type} for ${symbol} must not contain a value`)
  }
  rules.set(rule.type, rule)
}

function validateTradingRulePrecision({ rules, market, baseAsset, symbol }) {
  if (rules.size !== tradingRuleTypes.size) {
    throw new TypeError(`Token specification ${baseAsset}.${symbol} is missing a canonical trading rule`)
  }
  const priceIncrement = rules.get("PRICE_INCREMENT")
  const quantityIncrement = rules.get("QUANTITY_INCREMENT")
  if (
    priceIncrement.status !== "SUPPORTED" ||
    quantityIncrement.status !== "SUPPORTED" ||
    decimalPlaces(priceIncrement.value) !== market.pricePrecision ||
    decimalPlaces(quantityIncrement.value) !== market.quantityPrecision
  ) {
    throw new Error(
      `Token specification ${baseAsset}.${symbol} precision does not match its canonical increments`,
    )
  }
}

function validateSupportedOrderTypes({ market, baseAsset, symbol }) {
  if (
    !Array.isArray(market.supportedOrderTypes) ||
    market.supportedOrderTypes.length === 0 ||
    market.supportedOrderTypes.some((type) => typeof type !== "string" || !type.trim()) ||
    new Set(market.supportedOrderTypes).size !== market.supportedOrderTypes.length
  ) {
    throw new TypeError(
      `Token specification ${baseAsset}.${symbol} contains invalid supported order types`,
    )
  }
}

function validateUnvalidatedConstraints({ market, baseAsset, symbol }) {
  if (
    !Array.isArray(market.unvalidatedConstraints) ||
    market.unvalidatedConstraints.some((constraint) =>
      !isRecord(constraint) ||
      typeof constraint.type !== "string" ||
      !constraint.type.trim() ||
      typeof constraint.scope !== "string" ||
      !constraint.scope.trim() ||
      typeof constraint.sourceFilterType !== "string" ||
      !constraint.sourceFilterType.trim(),
    )
  ) {
    throw new TypeError(
      `Token specification ${baseAsset}.${symbol} contains invalid unvalidated constraint diagnostics`,
    )
  }
}

function validateExtendedMarketMetadata({ market, baseAsset, symbol }) {
  const fields = ["tradingRules", "supportedOrderTypes", "unvalidatedConstraints"]
  if (!fields.some((field) => Object.hasOwn(market, field))) {
    return
  }
  if (
    !fields.every((field) => Object.hasOwn(market, field)) ||
    !Array.isArray(market.tradingRules) ||
    market.tradingRules.length !== tradingRuleTypes.size
  ) {
    throw new TypeError(
      `Token specification ${baseAsset}.${symbol} contains incomplete canonical market metadata`,
    )
  }
  const rules = new Map()
  for (const rule of market.tradingRules) {
    validateTradingRule({
      rule,
      rules,
      baseAsset,
      symbol,
    })
  }
  validateTradingRulePrecision({
    rules,
    market,
    baseAsset,
    symbol,
  })
  validateSupportedOrderTypes({
    market,
    baseAsset,
    symbol,
  })
  validateUnvalidatedConstraints({
    market,
    baseAsset,
    symbol,
  })
}

function requirePrecision({ value, field }) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative integer`)
  }
}

/**
 * Count the effective decimal places in a positive exchange increment.
 *
 * @param {string} value - Exact decimal increment returned by the configured broker.
 * @returns {number} Number of fractional decimal places after trailing zeroes are removed.
 */
export function decimalPlaces(value) {
  let normalized
  try {
    normalized = normalizeDecimalString({
      value,
      allowNegative: false,
      field: "exchange increment",
    })
  } catch (cause) {
    throw new TypeError("Exchange increment must be a positive decimal string", { cause })
  }
  if (
    compareDecimal({
      left: normalized,
      right: "0",
    }) <= 0
  ) {
    throw new RangeError("Exchange increment must be positive")
  }
  const fraction = normalized.split(".")[1] ?? ""
  return fraction.replace(/0+$/, "").length
}

/**
 * Build one market specification from authoritative broker exchange increments.
 *
 * @param {{metadata: object}} options - Normalized broker market metadata.
 * @returns {{baseAsset: string, market: object}} Base-token identity and pair-specific precision.
 */
export function createMarketSpecification({ metadata } = {}) {
  if (!isRecord(metadata)) {
    throw new TypeError("metadata must be an object")
  }
  const { symbol, baseAsset, quoteAsset, tickSize, stepSize } = metadata
  if (!isMarketSymbol(symbol)) {
    throw new TypeError("metadata.symbol must be a normalized market symbol")
  }
  if (!isAssetCode(baseAsset) || !isAssetCode(quoteAsset)) {
    throw new TypeError("metadata must contain normalized baseAsset and quoteAsset codes")
  }
  if (symbol !== `${baseAsset}${quoteAsset}`) {
    throw new Error(`Market symbol ${symbol} does not match baseAsset + quoteAsset`)
  }

  return Object.freeze({
    baseAsset,
    market: Object.freeze({
      quoteAsset,
      pricePrecision: decimalPlaces(tickSize),
      quantityPrecision: decimalPlaces(stepSize),
      ...(Array.isArray(metadata.tradingRules)
        ? { tradingRules: metadata.tradingRules }
        : {}),
      ...(Array.isArray(metadata.supportedOrderTypes)
        ? { supportedOrderTypes: metadata.supportedOrderTypes }
        : {}),
      ...(Array.isArray(metadata.unvalidatedConstraints)
        ? { unvalidatedConstraints: metadata.unvalidatedConstraints }
        : {}),
    }),
  })
}

/**
 * Validate the shared token registry and reject ambiguous market ownership.
 *
 * @param {unknown} tokenSpecifications - Parsed token-specification.json value.
 * @returns {object} The validated registry.
 */
export function validateTokenSpecifications(tokenSpecifications) {
  if (!isRecord(tokenSpecifications)) {
    throw new TypeError("Token specifications must be a JSON object keyed by base asset")
  }

  const marketOwners = new Map()
  for (const [baseAsset, token] of Object.entries(tokenSpecifications)) {
    if (!isAssetCode(baseAsset) || !isRecord(token) || token.baseAsset !== baseAsset) {
      throw new TypeError(`Token specification key and baseAsset must match: ${baseAsset}`)
    }
    if (!isRecord(token.markets)) {
      throw new TypeError(`Token specification ${baseAsset} must contain a markets object`)
    }
    for (const [symbol, market] of Object.entries(token.markets)) {
      if (!isMarketSymbol(symbol) || !isRecord(market) || !isAssetCode(market.quoteAsset)) {
        throw new TypeError(`Token specification ${baseAsset} contains malformed market metadata: ${symbol}`)
      }
      if (symbol !== `${baseAsset}${market.quoteAsset}`) {
        throw new Error(`Token specification market ${symbol} does not match base asset ${baseAsset} and quote asset ${market.quoteAsset}`)
      }
      requirePrecision({
        value: market.pricePrecision,
        field: `${baseAsset}.${symbol}.pricePrecision`,
      })
      requirePrecision({
        value: market.quantityPrecision,
        field: `${baseAsset}.${symbol}.quantityPrecision`,
      })
      validateExtendedMarketMetadata({
        market,
        baseAsset,
        symbol,
      })
      if (marketOwners.has(symbol)) {
        throw new Error(`Market ${symbol} is assigned to multiple token entries`)
      }
      marketOwners.set(symbol, baseAsset)
    }
  }

  return tokenSpecifications
}

/**
 * Add one missing market to the base-token registry without mutating it.
 *
 * Existing market metadata is operator-maintained and is never overwritten.
 *
 * @param {{tokenSpecifications: object, metadata: object}} options - Existing registry and fresh broker metadata.
 * @returns {object} New token registry.
 */
export function mergeTokenSpecifications({ tokenSpecifications = {}, metadata } = {}) {
  validateTokenSpecifications(tokenSpecifications)
  const { baseAsset, market } = createMarketSpecification({ metadata })
  const { symbol } = metadata
  const existingToken = tokenSpecifications[baseAsset]
  if (existingToken?.markets && Object.hasOwn(existingToken.markets, symbol)) {
    return tokenSpecifications
  }

  const updated = {
    ...tokenSpecifications,
    [baseAsset]: {
      ...(existingToken ?? {}),
      baseAsset,
      markets: {
        ...(existingToken?.markets ?? {}),
        [symbol]: market,
      },
    },
  }
  return validateTokenSpecifications(updated)
}

/**
 * Attach authoritative market precision to each strategy pair using exact registry membership.
 *
 * @param {{pairs: object, tokenSpecifications: object}} options - Operator pairs and shared token registry.
 * @returns {object} New runtime pair map enriched with exchange-derived precision.
 * @throws {TypeError|Error} If the registry is malformed, a pair is missing, or precision is duplicated in strategy config.
 */
export function resolvePairSpecifications({ pairs, tokenSpecifications } = {}) {
  if (!isRecord(pairs)) {
    throw new TypeError("Strategy pairs must be an object")
  }
  validateTokenSpecifications(tokenSpecifications)

  const markets = new Map()
  for (const [baseAsset, token] of Object.entries(tokenSpecifications)) {
    for (const [symbol, market] of Object.entries(token.markets)) {
      markets.set(symbol, { baseAsset,
...market })
    }
  }

  const resolvedPairs = {}
  for (const [symbol, pair] of Object.entries(pairs)) {
    if (!isRecord(pair)) {
      throw new TypeError(`Strategy pair ${symbol} must be an object`)
    }
    if (Object.hasOwn(pair, "pricePrecision") || Object.hasOwn(pair, "quantityPrecision")) {
      throw new Error(`Strategy pair ${symbol} must not define pricePrecision or quantityPrecision; use token-specification.json`)
    }
    const specification = markets.get(symbol)
    if (!specification) {
      throw new Error(`Missing token specification metadata for configured market ${symbol}`)
    }
    resolvedPairs[symbol] = {
      ...pair,
      pricePrecision: specification.pricePrecision,
      quantityPrecision: specification.quantityPrecision,
    }
  }

  return resolvedPairs
}
