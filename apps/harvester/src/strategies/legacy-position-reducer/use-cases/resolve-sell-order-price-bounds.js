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

function createReadyResult({ action, bounds = null }) {
  return Object.freeze({
    status: "READY",
    action,
    bounds,
  })
}

function createDeferredResult({ reasonCode, explanation, bounds = null } = {}) {
  return Object.freeze({
    status: "DEFERRED",
    reasonCode,
    explanation,
    bounds,
  })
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
  const { amount } = matches[0].value ?? {}
  try {
    assertDecimalString({
      value: amount,
      field: "PRICE_INCREMENT",
    })
  } catch {
    return undefined
  }
  return compareDecimal({
    left: amount,
    right: "0",
  }) > 0 ? amount : undefined
}

function validateBound({ value, field }) {
  if (value === undefined || value === null) {
    return undefined
  }
  assertDecimalString({
    value,
    field,
  })
  if (compareDecimal({
    left: value,
    right: "0",
  }) <= 0) {
    throw new RangeError(`${field} must be greater than zero`)
  }
  return value
}

function readSellPriceInputs({ action, bounds }) {
  try {
    const { minPrice: rawMinPrice, maxPrice: rawMaxPrice } = bounds
    const minPrice = validateBound({
      value: rawMinPrice,
      field: "orderPriceBounds.minPrice",
    })
    const maxPrice = validateBound({
      value: rawMaxPrice,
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
    if (minPrice === undefined && maxPrice === undefined) {
      return createDeferredResult({
        reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID",
        explanation: "The broker returned an empty dynamic order-price interval",
        bounds,
      })
    }
    return Object.freeze({
      status: "READY",
      minPrice,
      maxPrice,
      profitabilityFloor: action.plan.price,
      plannedPrice: action.price,
    })
  } catch (error) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID",
      explanation: error?.message ?? "The SELL price or broker bounds are invalid",
      bounds,
    })
  }
}

function resolveTickAlignedInterval({ minPrice, maxPrice, profitabilityFloor, priceIncrement, bounds }) {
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

  const lower = roundDecimalToIncrement({
    value: lowerLimit,
    increment: priceIncrement,
    direction: "up",
  })
  const upper = maxPrice === undefined
    ? undefined
    : roundDecimalToIncrement({
      value: maxPrice,
      increment: priceIncrement,
      direction: "down",
    })
  if (upper !== undefined && compareDecimal({
    left: lower,
    right: upper,
  }) > 0) {
    return createDeferredResult({
      reasonCode: "NO_TICK_ALIGNED_PROFITABLE_SELL_PRICE",
      explanation: "No price aligned to the broker increment exists inside the profitable permitted interval",
      bounds,
    })
  }
  return Object.freeze({
    status: "READY",
    lower,
    upper,
  })
}

function resolveFinalSellPrice({ plannedPrice, profitabilityFloor, minPrice, maxPrice, lower, upper, bounds }) {
  let price = maxDecimal({
    left: plannedPrice,
    right: lower,
  })
  if (upper !== undefined && compareDecimal({
    left: price,
    right: upper,
  }) > 0) {
    price = upper
  }
  if (compareDecimal({
    left: price,
    right: profitabilityFloor,
  }) < 0 ||
      (minPrice !== undefined && compareDecimal({
        left: price,
        right: minPrice,
      }) < 0) ||
      (maxPrice !== undefined && compareDecimal({
        left: price,
        right: maxPrice,
      }) > 0)) {
    return createDeferredResult({
      reasonCode: "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS",
      explanation: "The profitable SELL price cannot be placed inside the current broker interval",
      bounds,
    })
  }
  return Object.freeze({
    status: "READY",
    price,
  })
}

function applySellPriceBounds({ action, marketMetadata, bounds }) {
  const inputs = readSellPriceInputs({
    action,
    bounds,
  })
  if (inputs.status !== "READY") {
    return inputs
  }
  const priceIncrement = getPriceIncrement({
    marketMetadata,
  })
  if (!priceIncrement) {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_INCREMENT_UNAVAILABLE",
      explanation: "The SELL cannot be aligned to a validated price increment",
      bounds,
    })
  }
  const interval = resolveTickAlignedInterval({
    ...inputs,
    priceIncrement,
    bounds,
  })
  if (interval.status !== "READY") {
    return interval
  }
  const finalPrice = resolveFinalSellPrice({
    ...inputs,
    ...interval,
    bounds,
  })
  if (finalPrice.status !== "READY") {
    return finalPrice
  }
  return createReadyResult({
    action: Object.freeze({
      ...action,
      price: finalPrice.price,
    }),
    bounds,
  })
}

async function fetchBrokerPriceBounds({ broker, marketMetadata, action }) {
  if (typeof broker?.getOrderPriceBounds !== "function") {
    return hasDynamicPriceConstraint({ marketMetadata })
      ? {
        status: "UNAVAILABLE",
        explanation: "The market advertises a dynamic price constraint but the broker does not provide current normalized bounds",
      }
      : { status: "NOT_APPLICABLE" }
  }
  try {
    const result = await broker.getOrderPriceBounds({
      symbol: marketMetadata.market?.symbol,
      side: action.side,
    })
    if (result?.ok !== true) {
      return {
        status: "UNAVAILABLE",
        explanation: result?.errors?.[0]?.message ??
          "The broker could not authoritatively resolve current order-price bounds",
      }
    }
    return {
      status: "RESOLVED",
      bounds: result.data,
    }
  } catch (error) {
    return {
      status: "UNAVAILABLE",
      explanation: error?.message ??
        "The broker could not authoritatively resolve current order-price bounds",
    }
  }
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
    return createReadyResult({
      action,
    })
  }
  const resolution = await fetchBrokerPriceBounds({
    broker,
    marketMetadata,
    action,
  })
  if (resolution.status === "NOT_APPLICABLE") {
    return createReadyResult({
      action,
    })
  }
  if (resolution.status === "UNAVAILABLE") {
    return createDeferredResult({
      reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
      explanation: resolution.explanation,
    })
  }
  const bounds = resolution.bounds
  if (bounds?.status === "NOT_APPLICABLE") {
    return createReadyResult({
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
  return applySellPriceBounds({
    action,
    marketMetadata,
    bounds,
  })
}
