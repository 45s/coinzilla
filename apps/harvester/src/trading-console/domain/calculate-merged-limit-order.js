import { SystemCustomError } from "@coinzilla/utils"

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/

export class TradingConsoleMergeError extends SystemCustomError {
  constructor({ code, message, cause } = {}) {
    super(message ?? "The selected orders cannot be merged.", {
      code: code ?? "TRADING_CONSOLE_MERGE_FAILED",
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function fail(code, message) {
  throw new TradingConsoleMergeError({ code, message })
}

function parseDecimal(value, field, { allowZero = false } = {}) {
  if (typeof value !== "string" && typeof value !== "number") {
    fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", `${field} must be an exact decimal value.`)
  }
  const text = String(value)
  if (!DECIMAL_PATTERN.test(text)) {
    fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", `${field} must be a positive exact decimal value.`)
  }
  const [whole, fraction = ""] = text.split(".")
  const coefficient = BigInt(`${whole}${fraction}`)
  if (coefficient < 0n || coefficient === 0n && !allowZero) {
    fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", `${field} must be greater than zero.`)
  }
  return { coefficient, scale: fraction.length }
}

function powerOfTen(scale) {
  return 10n ** BigInt(scale)
}

function normalizeDecimal({ coefficient, scale }) {
  let value = coefficient
  let normalizedScale = scale
  while (normalizedScale > 0 && value % 10n === 0n) {
    value /= 10n
    normalizedScale -= 1
  }
  return { coefficient: value, scale: normalizedScale }
}

function formatDecimal(value) {
  const normalized = normalizeDecimal(value)
  const negative = normalized.coefficient < 0n
  const digits = (negative ? -normalized.coefficient : normalized.coefficient).toString()
  if (normalized.scale === 0) {
    return `${negative ? "-" : ""}${digits}`
  }
  const padded = digits.padStart(normalized.scale + 1, "0")
  const splitAt = padded.length - normalized.scale
  return `${negative ? "-" : ""}${padded.slice(0, splitAt)}.${padded.slice(splitAt)}`
}

function addDecimals(left, right) {
  const scale = Math.max(left.scale, right.scale)
  return normalizeDecimal({
    coefficient: left.coefficient * powerOfTen(scale - left.scale)
      + right.coefficient * powerOfTen(scale - right.scale),
    scale,
  })
}

function multiplyDecimals(left, right) {
  return normalizeDecimal({
    coefficient: left.coefficient * right.coefficient,
    scale: left.scale + right.scale,
  })
}

function compareDecimals(left, right) {
  const scale = Math.max(left.scale, right.scale)
  const leftValue = left.coefficient * powerOfTen(scale - left.scale)
  const rightValue = right.coefficient * powerOfTen(scale - right.scale)
  return leftValue === rightValue ? 0 : leftValue > rightValue ? 1 : -1
}

function isExactMultiple(value, increment) {
  const numerator = value.coefficient * powerOfTen(increment.scale)
  const denominator = powerOfTen(value.scale) * increment.coefficient
  return numerator % denominator === 0n
}

function resolveLimitPrice(order) {
  const value = order.limitPrice?.amount ?? order.limitPrice ?? order.price
  return parseDecimal(value, "Source order limit price")
}

function resolveQuantity(order, field) {
  const value = order[field]?.amount ?? order[field]
  return parseDecimal(value, `Source order ${field}`)
}

function validateOrders(orders) {
  if (!Array.isArray(orders) || orders.length < 2) {
    fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", "Select at least two open LIMIT orders.")
  }
  const first = orders[0]
  const seenIds = new Set()
  const executionPolicy = JSON.stringify(first.executionPolicy ?? null)
  for (const order of orders) {
    if (!order || typeof order !== "object"
      || typeof order.brokerOrderId !== "string" || !order.brokerOrderId.trim()
      || seenIds.has(order.brokerOrderId)
      || order.symbol !== first.symbol
      || order.side !== first.side
      || order.type !== "LIMIT"
      || order.status !== "OPEN" && order.status !== "PARTIALLY_FILLED"
      || typeof order.timeInForce !== "string" || !order.timeInForce.trim()
      || order.timeInForce !== first.timeInForce
      || JSON.stringify(order.executionPolicy ?? null) !== executionPolicy
      || order.expiryTime !== first.expiryTime) {
      fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", "Orders must be distinct, open LIMIT orders from the same market and side.")
    }
    seenIds.add(order.brokerOrderId)
    if (order.providerInstanceId !== first.providerInstanceId
      || order.accountId !== first.accountId
      || order.environment !== first.environment) {
      fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", "Orders from different provider accounts or environments cannot be merged.")
    }
  }
  if (typeof first.symbol !== "string" || !/^[A-Z0-9]{2,30}$/.test(first.symbol)
    || !["BUY", "SELL"].includes(first.side)) {
    fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", "The selected orders have an invalid market or side.")
  }
}

function resolveMarketRule(marketRules, name, required = true) {
  const value = marketRules?.[name]?.amount ?? marketRules?.[name]
  if (value === undefined || value === null) {
    if (!required) return undefined
    fail("TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE", `Exchange ${name} is unavailable; merging is disabled.`)
  }
  return parseDecimal(value, `Exchange ${name}`)
}

function resolveAveragePrice({ quoteNotional, quantity, tickSize }) {
  const numerator = quoteNotional.coefficient
    * powerOfTen(quantity.scale + tickSize.scale)
  const denominator = quantity.coefficient
    * powerOfTen(quoteNotional.scale)
    * tickSize.coefficient
  if (numerator % denominator !== 0n) {
    fail("TRADING_CONSOLE_MERGE_PRICE_INCREMENT_INVALID", "The exact weighted-average price is not representable on the exchange price increment; no rounding was applied.")
  }
  return multiplyDecimals(tickSize, {
    coefficient: numerator / denominator,
    scale: 0,
  })
}

/**
 * Calculate a replacement LIMIT order without floating-point arithmetic.
 * The average price is rejected when it cannot preserve exact notional on the
 * exchange tick size; it is never rounded to a different economic value.
 */
export function calculateMergedLimitOrder({ orders, marketRules } = {}) {
  validateOrders(orders)
  const tickSize = resolveMarketRule(marketRules, "tickSize")
  const stepSize = resolveMarketRule(marketRules, "stepSize")
  const minQuantity = resolveMarketRule(marketRules, "minQuantity", false)
  const maxQuantity = resolveMarketRule(marketRules, "maxQuantity", false)
  const minNotional = resolveMarketRule(marketRules, "minNotional", false)
  const maxNotional = resolveMarketRule(marketRules, "maxNotional", false)

  let quantity = { coefficient: 0n, scale: 0 }
  let quoteNotional = { coefficient: 0n, scale: 0 }
  const sourceOrderIds = []
  for (const order of orders) {
    const original = resolveQuantity(order, "originalQuantity")
    const executed = parseDecimal(order.executedQuantity?.amount ?? order.executedQuantity, "Source order executedQuantity", { allowZero: true })
    const remaining = resolveQuantity(order, "remainingQuantity")
    if (compareDecimals(addDecimals(executed, remaining), original) !== 0) {
      fail("TRADING_CONSOLE_MERGE_SELECTION_INVALID", "A source order has inconsistent original, executed and remaining quantities.")
    }
    const price = resolveLimitPrice(order)
    quantity = addDecimals(quantity, remaining)
    quoteNotional = addDecimals(quoteNotional, multiplyDecimals(remaining, price))
    sourceOrderIds.push(order.brokerOrderId)
  }

  if (!isExactMultiple(quantity, stepSize)) {
    fail("TRADING_CONSOLE_MERGE_QUANTITY_INCREMENT_INVALID", "The combined remaining quantity does not satisfy the exchange quantity increment.")
  }
  if (minQuantity && compareDecimals(quantity, minQuantity) < 0) {
    fail("TRADING_CONSOLE_MERGE_MIN_QUANTITY_INVALID", "The combined remaining quantity is below the exchange minimum.")
  }
  if (maxQuantity && compareDecimals(quantity, maxQuantity) > 0) {
    fail("TRADING_CONSOLE_MERGE_MAX_QUANTITY_INVALID", "The combined remaining quantity exceeds the exchange maximum.")
  }
  if (minNotional && compareDecimals(quoteNotional, minNotional) < 0) {
    fail("TRADING_CONSOLE_MERGE_MIN_NOTIONAL_INVALID", "The combined remaining notional is below the exchange minimum.")
  }
  if (maxNotional && compareDecimals(quoteNotional, maxNotional) > 0) {
    fail("TRADING_CONSOLE_MERGE_MAX_NOTIONAL_INVALID", "The combined remaining notional exceeds the exchange maximum.")
  }

  const price = resolveAveragePrice({ quoteNotional, quantity, tickSize })
  if (compareDecimals(multiplyDecimals(quantity, price), quoteNotional) !== 0) {
    fail("TRADING_CONSOLE_MERGE_PRICE_INCREMENT_INVALID", "The exchange price increment would change the combined limit notional.")
  }

  return Object.freeze({
    symbol: orders[0].symbol,
    side: orders[0].side,
    type: "LIMIT",
    quantity: formatDecimal(quantity),
    price: formatDecimal(price),
    quoteNotional: formatDecimal(quoteNotional),
    timeInForce: orders[0].timeInForce,
    ...(orders[0].expiryTime === undefined ? {} : { expiryTime: orders[0].expiryTime }),
    ...(orders[0].executionPolicy === undefined ? {} : { executionPolicy: orders[0].executionPolicy }),
    sourceOrderIds: Object.freeze(sourceOrderIds),
  })
}
