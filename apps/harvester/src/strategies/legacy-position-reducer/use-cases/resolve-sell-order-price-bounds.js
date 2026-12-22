import {
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  roundDecimalToIncrement,
} from "@coinzilla/utils"

function hasDynamicPriceConstraint({ marketMetadata }) {
  return Array.isArray(marketMetadata?.unvalidatedConstraints) &&
    marketMetadata.unvalidatedConstraints.some((constraint) =>
      constraint?.type === "DYNAMIC_PRICE_BAND"
    )
}

function getPriceIncrement({ marketMetadata }) {
  const constraints = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(constraints)) {
    return undefined
  }
  const matches = constraints.filter((constraint) =>
    constraint.type === "PRICE_INCREMENT" && constraint.status === "SUPPORTED"
  )
  if (matches.length !== 1) {
    return undefined
  }
  const increment = matches[0].value?.amount
  try {
    assertDecimalString({ value: increment, field: "PRICE_INCREMENT" })
  } catch {
    return undefined
  }
  return compareDecimal({ left: increment, right: "0" }) > 0
    ? increment
    : undefined
}

function createDeferredResult({ reasonCode, explanation, bounds } = {}) {
  return Object.freeze({
    status: "DEFERRED",
    reasonCode,
    explanation,
    bounds: bounds ?? null,
  })
}

function validateBound({ value, field }) {
  if (value === undefined || value === null) {
    return undefined
  }
  assertDecimalString({ value, field })
  if (compareDecimal({ left: value, right: "0" }) <= 0) {
    throw new RangeError(`${field} must be greater than zero`)
  }
  return value
}

/**
 * Apply fresh broker-owned price bounds to one already-profitable SELL action.
 * The profitability floor is immutable: the final order price may only be raised
 * to the permitted interval or lowered to its upper edge while remaining above it.
 *
 * @param {{broker: object, marketMetadata: object, action: object}} input
 * @returns {Promise<{status: "READY", action: object, bounds?: object}|{status: "DEFERRED", reasonCode: string, explanation: string, bounds: object|null}>}
 */
export async function resolveLegacyPositionReducerSellPriceBounds({
  broker,
  marketMetadata,
  action,
} = {}) {
  if (action?.side !== "SELL") {
    return Object.freeze({
      status: "READY",
      action,
      bounds: null,
    })
  }
  if (typeof broker?.getOrderPriceBounds !== "function") {
    if (!hasDynamicPriceConstraint({ marketMetadata })) {
      return Object.freeze({
        status: "READY",
        action,
        bounds: null,
      })
    }
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
      explanation: "The market advertises a dynamic price constraint but the broker does not provide current normalized bounds",
    })
  }

  let result
  try {
    result = await broker.getOrderPriceBounds({
      symbol: marketMetadata.market?.symbol,
      side: action.side,
    })
  } catch (error) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
      explanation: error?.message ?? "The broker failed to resolve current order-price bounds",
    })
  }
  if (result?.ok !== true) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
      explanation: result?.errors?.[0]?.message ??
        "The broker could not authoritatively resolve current order-price bounds",
    })
  }
  const bounds = result.data
  if (bounds?.status === "NOT_APPLICABLE") {
    return Object.freeze({
      status: "READY",
      action,
      bounds,
    })
  }
  if (bounds?.status !== "SUPPORTED") {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
      explanation: "The broker returned no supported current order-price interval",
      bounds,
    })
  }

  let minPrice
  let maxPrice
  let profitabilityFloor
  let plannedPrice
  try {
    minPrice = validateBound({
      value: bounds.minPrice,
      field: "orderPriceBounds.minPrice",
    })
    maxPrice = validateBound({
      value: bounds.maxPrice,
      field: "orderPriceBounds.maxPrice",
    })
    assertDecimalString({
      value: action.plan?.price,
      field: "sellPlan.price",
    })
    assertDecimalString({
      value: action.price,
      field: "sellAction.price",
    })
    profitabilityFloor = action.plan.price
    plannedPrice = action.price
  } catch (error) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID",
      explanation: error?.message ?? "The SELL price or broker bounds are invalid",
      bounds,
    })
  }
  if (minPrice === undefined && maxPrice === undefined) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID",
      explanation: "The broker returned an empty dynamic order-price interval",
      bounds,
    })
  }
  const priceIncrement = getPriceIncrement({ marketMetadata })
  if (!priceIncrement) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_INCREMENT_UNAVAILABLE",
      explanation: "The SELL cannot be aligned to a validated price increment",
      bounds,
    })
  }

  const lowerLimit = minPrice === undefined
    ? profitabilityFloor
    : maxDecimal({
      left: profitabilityFloor,
      right: minPrice,
    })
  if (maxPrice !== undefined && compareDecimal({
    left: lowerLimit,
    right: maxPrice,
  }) > 0) {
    return createDeferredResult({
      reasonCode: "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS",
      explanation: "The profitable SELL floor is above the broker's current maximum permitted price",
      bounds,
    })
  }

  const alignedMinimum = roundDecimalToIncrement({
    value: lowerLimit,
    increment: priceIncrement,
    direction: "up",
  })
  const alignedMaximum = maxPrice === undefined
    ? undefined
    : roundDecimalToIncrement({
      value: maxPrice,
      increment: priceIncrement,
      direction: "down",
    })
  if (alignedMaximum !== undefined && compareDecimal({
    left: alignedMinimum,
    right: alignedMaximum,
  }) > 0) {
    return createDeferredResult({
      reasonCode: "NO_TICK_ALIGNED_PROFITABLE_SELL_PRICE",
      explanation: "No price aligned to the broker increment exists inside the profitable permitted interval",
      bounds,
    })
  }

  let price = maxDecimal({
    left: plannedPrice,
    right: alignedMinimum,
  })
  if (alignedMaximum !== undefined && compareDecimal({
    left: price,
    right: alignedMaximum,
  }) > 0) {
    price = alignedMaximum
  }
  if (compareDecimal({ left: price, right: profitabilityFloor }) < 0 ||
      (minPrice !== undefined && compareDecimal({ left: price, right: minPrice }) < 0) ||
      (maxPrice !== undefined && compareDecimal({ left: price, right: maxPrice }) > 0)) {
    return createDeferredResult({
      reasonCode: "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS",
      explanation: "The profitable SELL price cannot be placed inside the current broker interval",
      bounds,
    })
  }

  return Object.freeze({
    status: "READY",
    action: Object.freeze({
      ...action,
      price,
    }),
    bounds,
  })
}
