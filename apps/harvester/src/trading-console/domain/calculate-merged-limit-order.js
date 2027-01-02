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

function fail({ code, message }) {
  throw new TradingConsoleMergeError({
    code,
    message,
  })
}

function parseDecimal({ value, field, allowZero = false } = {}) {
  if (typeof value !== "string") {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: `${field} must be an exact decimal value.`,
    })
  }
  const text = String(value)
  if (!DECIMAL_PATTERN.test(text)) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: `${field} must be a positive exact decimal value.`,
    })
  }
  const [whole, fraction = ""] = text.split(".")
  const coefficient = BigInt(`${whole}${fraction}`)
  if (coefficient === 0n && !allowZero) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: `${field} must be greater than zero.`,
    })
  }
  return {
    coefficient,
    scale: fraction.length,
  }
}

function powerOfTen(scale) {
  return 10n ** BigInt(scale)
}

function normalizeDecimal({ coefficient, scale } = {}) {
  let value = coefficient
  let normalizedScale = scale
  while (normalizedScale > 0 && value % 10n === 0n) {
    value /= 10n
    normalizedScale -= 1
  }
  return {
    coefficient: value,
    scale: normalizedScale,
  }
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

function addDecimals({ left, right } = {}) {
  const scale = Math.max(left.scale, right.scale)
  return normalizeDecimal({
    coefficient: left.coefficient * powerOfTen(scale - left.scale)
      + right.coefficient * powerOfTen(scale - right.scale),
    scale,
  })
}

function multiplyDecimals({ left, right } = {}) {
  return normalizeDecimal({
    coefficient: left.coefficient * right.coefficient,
    scale: left.scale + right.scale,
  })
}

function compareDecimals({ left, right } = {}) {
  const scale = Math.max(left.scale, right.scale)
  const leftValue = left.coefficient * powerOfTen(scale - left.scale)
  const rightValue = right.coefficient * powerOfTen(scale - right.scale)
  if (leftValue === rightValue) {
    return 0
  }
  return leftValue > rightValue ? 1 : -1
}

function isExactMultiple({ value, increment } = {}) {
  const numerator = value.coefficient * powerOfTen(increment.scale)
  const denominator = powerOfTen(value.scale) * increment.coefficient
  return numerator % denominator === 0n
}

function resolveLimitPrice(order) {
  const value = order.limitPrice?.amount ?? order.limitPrice ?? order.price
  return parseDecimal({
    value,
    field: "Source order limit price",
  })
}

function resolveQuantity({ order, field } = {}) {
  const value = order[field]?.amount ?? order[field]
  return parseDecimal({
    value,
    field: `Source order ${field}`,
  })
}

function hasValidOrderIdentity({ order, first, seenIds } = {}) {
  return order && typeof order === "object"
    && typeof order.brokerOrderId === "string"
    && order.brokerOrderId.trim().length > 0
    && !seenIds.has(order.brokerOrderId)
    && order.symbol === first.symbol
    && order.side === first.side
    && order.type === "LIMIT"
    && ["OPEN", "PARTIALLY_FILLED"].includes(order.status)
}

function hasCompatibleOrderPolicy({ order, first, executionPolicy } = {}) {
  return typeof order.timeInForce === "string"
    && order.timeInForce.trim().length > 0
    && order.timeInForce === "GTC"
    && JSON.stringify(order.executionPolicy ?? null) === executionPolicy
    && order.expiryTime === first.expiryTime
}

function hasSameAccountScope({ order, first } = {}) {
  return order.providerInstanceId === first.providerInstanceId
    && order.accountId === first.accountId
    && order.environment === first.environment
}

function validateOrderShape({ order, first, seenIds, executionPolicy } = {}) {
  if (!hasValidOrderIdentity({
    order,
    first,
    seenIds,
  })
    || !hasCompatibleOrderPolicy({
    order,
    first,
    executionPolicy,
  })) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Orders must be distinct, open LIMIT orders from the same market and side.",
    })
  }
  if (!hasSameAccountScope({
    order,
    first,
  })) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Orders from different provider accounts or environments cannot be merged.",
    })
  }
  seenIds.add(order.brokerOrderId)
}

function validateOrders(orders) {
  if (!Array.isArray(orders) || orders.length < 2) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Select at least two open LIMIT orders.",
    })
  }
  const [first] = orders
  if (!first || typeof first !== "object"
    || typeof first.symbol !== "string" || !/^[A-Z0-9]{2,30}$/.test(first.symbol)
    || !["BUY", "SELL"].includes(first.side)) {
    fail({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "The selected orders have an invalid market or side.",
    })
  }
  const seenIds = new Set()
  const executionPolicy = JSON.stringify(first.executionPolicy ?? null)
  for (const order of orders) {
    validateOrderShape({
      order,
      first,
      seenIds,
      executionPolicy,
    })
  }
}

function resolveMarketRule({ marketRules, name, required = true } = {}) {
  const value = marketRules?.[name]?.amount ?? marketRules?.[name]
  if (value === undefined || value === null) {
    if (!required) {
      return undefined
    }
    fail({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE",
      message: `Exchange ${name} is unavailable; merging is disabled.`,
    })
  }
  return parseDecimal({
    value,
    field: `Exchange ${name}`,
  })
}

function resolveMarketRules(marketRules) {
  return {
    tickSize: resolveMarketRule({
      marketRules,
      name: "tickSize",
    }),
    minPrice: resolveMarketRule({
      marketRules,
      name: "minPrice",
      required: false,
    }),
    maxPrice: resolveMarketRule({
      marketRules,
      name: "maxPrice",
      required: false,
    }),
    stepSize: resolveMarketRule({
      marketRules,
      name: "stepSize",
    }),
    minQuantity: resolveMarketRule({
      marketRules,
      name: "minQuantity",
      required: false,
    }),
    maxQuantity: resolveMarketRule({
      marketRules,
      name: "maxQuantity",
      required: false,
    }),
    minNotional: resolveMarketRule({
      marketRules,
      name: "minNotional",
      required: false,
    }),
    maxNotional: resolveMarketRule({
      marketRules,
      name: "maxNotional",
      required: false,
    }),
  }
}

function calculateTotals(orders) {
  let quantity = {
    coefficient: 0n,
    scale: 0,
  }
  let quoteNotional = {
    coefficient: 0n,
    scale: 0,
  }
  const sourceOrderIds = []
  for (const order of orders) {
    const original = resolveQuantity({
      order,
      field: "originalQuantity",
    })
    const executed = parseDecimal({
      value: order.executedQuantity?.amount ?? order.executedQuantity,
      field: "Source order executedQuantity",
      allowZero: true,
    })
    const remaining = resolveQuantity({
      order,
      field: "remainingQuantity",
    })
    if (compareDecimals({
      left: addDecimals({
        left: executed,
        right: remaining,
      }),
      right: original,
    }) !== 0) {
      fail({
        code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        message: "A source order has inconsistent original, executed and remaining quantities.",
      })
    }
    quantity = addDecimals({
      left: quantity,
      right: remaining,
    })
    quoteNotional = addDecimals({
      left: quoteNotional,
      right: multiplyDecimals({
        left: remaining,
        right: resolveLimitPrice(order),
      }),
    })
    sourceOrderIds.push(order.brokerOrderId)
  }
  return {
    quantity,
    quoteNotional,
    sourceOrderIds,
  }
}

function validateRange({ value, minimum, maximum, minimumCode, maximumCode, label } = {}) {
  if (minimum && compareDecimals({
      left: value,
      right: minimum,
    }) < 0) {
    fail({
      code: minimumCode,
      message: `The combined remaining ${label} is below the exchange minimum.`,
    })
  }
  if (maximum && compareDecimals({
      left: value,
      right: maximum,
    }) > 0) {
    fail({
      code: maximumCode,
      message: `The combined remaining ${label} exceeds the exchange maximum.`,
    })
  }
}

function validateMarketLimits({ quantity, quoteNotional, marketRules } = {}) {
  if (!isExactMultiple({
    value: quantity,
    increment: marketRules.stepSize,
  })) {
    fail({
      code: "TRADING_CONSOLE_MERGE_QUANTITY_INCREMENT_INVALID",
      message: "The combined remaining quantity does not satisfy the exchange quantity increment.",
    })
  }
  validateRange({
    value: quantity,
    minimum: marketRules.minQuantity,
    maximum: marketRules.maxQuantity,
    minimumCode: "TRADING_CONSOLE_MERGE_MIN_QUANTITY_INVALID",
    maximumCode: "TRADING_CONSOLE_MERGE_MAX_QUANTITY_INVALID",
    label: "quantity",
  })
  validateRange({
    value: quoteNotional,
    minimum: marketRules.minNotional,
    maximum: marketRules.maxNotional,
    minimumCode: "TRADING_CONSOLE_MERGE_MIN_NOTIONAL_INVALID",
    maximumCode: "TRADING_CONSOLE_MERGE_MAX_NOTIONAL_INVALID",
    label: "notional",
  })
}

function resolveAveragePrice({ quoteNotional, quantity, tickSize } = {}) {
  const numerator = quoteNotional.coefficient
    * powerOfTen(quantity.scale + tickSize.scale)
  const denominator = quantity.coefficient
    * powerOfTen(quoteNotional.scale)
    * tickSize.coefficient
  if (numerator % denominator !== 0n) {
    fail({
      code: "TRADING_CONSOLE_MERGE_PRICE_INCREMENT_INVALID",
      message: "The exact weighted-average price is not representable on the exchange price increment; no rounding was applied.",
    })
  }
  return multiplyDecimals({
    left: tickSize,
    right: {
      coefficient: numerator / denominator,
      scale: 0,
    },
  })
}

function resolveExactPrice({ quantity, quoteNotional, tickSize } = {}) {
  const price = resolveAveragePrice({
    quoteNotional,
    quantity,
    tickSize,
  })
  if (compareDecimals({
    left: multiplyDecimals({
      left: quantity,
      right: price,
    }),
    right: quoteNotional,
  }) !== 0) {
    fail({
      code: "TRADING_CONSOLE_MERGE_PRICE_INCREMENT_INVALID",
      message: "The exchange price increment would change the combined limit notional.",
    })
  }
  return price
}

/**
 * Calculate a replacement LIMIT order without floating-point arithmetic.
 * The weighted-average price is rejected when it cannot preserve exact
 * notional on the exchange tick size; it is never rounded.
 */
export function calculateMergedLimitOrder({ orders, marketRules } = {}) {
  validateOrders(orders)
  const rules = resolveMarketRules(marketRules)
  const totals = calculateTotals(orders)
  validateMarketLimits({
    quantity: totals.quantity,
    quoteNotional: totals.quoteNotional,
    marketRules: rules,
  })
  const price = resolveExactPrice({
    quantity: totals.quantity,
    quoteNotional: totals.quoteNotional,
    tickSize: rules.tickSize,
  })
  validateRange({
    value: price,
    minimum: rules.minPrice,
    maximum: rules.maxPrice,
    minimumCode: "TRADING_CONSOLE_MERGE_MIN_PRICE_INVALID",
    maximumCode: "TRADING_CONSOLE_MERGE_MAX_PRICE_INVALID",
    label: "price",
  })
  return Object.freeze({
    symbol: orders[0].symbol,
    side: orders[0].side,
    type: "LIMIT",
    quantity: formatDecimal(totals.quantity),
    price: formatDecimal(price),
    quoteNotional: formatDecimal(totals.quoteNotional),
    timeInForce: "GTC",
    ...(orders[0].expiryTime === undefined ? {} : { expiryTime: orders[0].expiryTime }),
    ...(orders[0].executionPolicy === undefined ? {} : { executionPolicy: orders[0].executionPolicy }),
    sourceOrderIds: Object.freeze(totals.sourceOrderIds),
  })
}
