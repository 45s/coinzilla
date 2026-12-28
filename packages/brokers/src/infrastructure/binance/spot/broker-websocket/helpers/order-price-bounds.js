import { assertDecimalString, compareDecimal, multiplyDecimal } from "@coinzilla/utils"

const DYNAMIC_PRICE_FILTER_TYPES = Object.freeze([
  "PERCENT_PRICE",
  "PERCENT_PRICE_BY_SIDE",
])

function validateSide({ side }) {
  if (side !== "BUY" && side !== "SELL") {
    throw new TypeError("Order price bounds require side BUY or SELL")
  }
}

function readPositiveMultiplier({ value, field }) {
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

function resolveDynamicPriceFilters({ symbolInfo, side }) {
  const filters = Array.isArray(symbolInfo?.filters) ? symbolInfo.filters : []
  return filters.filter((filter) =>
    DYNAMIC_PRICE_FILTER_TYPES.includes(filter?.filterType)
  ).map((filter) => {
    const sidePrefix = side === "BUY" ? "bid" : "ask"
    const lowerMultiplier = filter.filterType === "PERCENT_PRICE_BY_SIDE"
      ? filter[`${sidePrefix}MultiplierDown`]
      : filter.multiplierDown
    const upperMultiplier = filter.filterType === "PERCENT_PRICE_BY_SIDE"
      ? filter[`${sidePrefix}MultiplierUp`]
      : filter.multiplierUp
    const { avgPriceMins } = filter
    if (!Number.isSafeInteger(avgPriceMins) || avgPriceMins < 0) {
      throw new TypeError("Dynamic order price constraint requires a non-negative avgPriceMins")
    }
    const normalizedLowerMultiplier = readPositiveMultiplier({
      value: lowerMultiplier,
      field: "dynamicPrice.lowerMultiplier",
    })
    const normalizedUpperMultiplier = readPositiveMultiplier({
      value: upperMultiplier,
      field: "dynamicPrice.upperMultiplier",
    })
    if (compareDecimal({
      left: normalizedLowerMultiplier,
      right: normalizedUpperMultiplier,
    }) > 0) {
      throw new RangeError("Dynamic order price lower multiplier exceeds its upper multiplier")
    }
    return Object.freeze({
      lowerMultiplier: normalizedLowerMultiplier,
      upperMultiplier: normalizedUpperMultiplier,
      avgPriceMins,
    })
  })
}

function validateReferencePrice({ data, symbol }) {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      data.symbol !== symbol || !Object.hasOwn(data, "referencePrice")) {
    throw new TypeError("Reference-price response is missing or mismatched market identity/referencePrice")
  }
  if (data.referencePrice === null) {
    return undefined
  }
  assertDecimalString({
    value: data.referencePrice,
    field: "referencePrice",
  })
  if (compareDecimal({
    left: data.referencePrice,
    right: "0",
  }) <= 0) {
    throw new RangeError("Reference price must be greater than zero")
  }
  if (!Number.isSafeInteger(data.timestamp) || data.timestamp < 0) {
    throw new TypeError("Reference-price response is missing a valid timestamp")
  }
  return Object.freeze({
    price: data.referencePrice,
    observedAt: data.timestamp,
    source: "REFERENCE_PRICE",
  })
}

async function readReferencePrice({ symbol, request }) {
  try {
    const response = await request({
      method: "referencePrice",
      params: { symbol },
    })
    return validateReferencePrice({
      data: response?.data,
      symbol,
    })
  } catch (error) {
    if (error?.code === -2043) {
      return undefined
    }
    throw error
  }
}

function validateAveragePrice({ data, avgPriceMins, symbol }) {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      (data.symbol !== undefined && data.symbol !== symbol) || data.mins !== avgPriceMins) {
    throw new TypeError(
      `Average-price response market/window does not match the required ${avgPriceMins}-minute constraint`,
    )
  }
  assertDecimalString({
    value: data.price,
    field: "averagePrice",
  })
  if (compareDecimal({
    left: data.price,
    right: "0",
  }) <= 0) {
    throw new RangeError("Average price must be greater than zero")
  }
  if (!Number.isSafeInteger(data.closeTime) || data.closeTime < 0) {
    throw new TypeError("Average-price response is missing a valid closeTime")
  }
  return Object.freeze({
    price: data.price,
    observedAt: data.closeTime,
    source: "AVERAGE_PRICE",
  })
}

async function readAveragePrice({ symbol, avgPriceMins, request, now }) {
  if (avgPriceMins === 0) {
    const response = await request({
      method: "ticker.price",
      params: { symbol },
    })
    if (response?.data?.symbol !== symbol) {
      throw new TypeError("Last-price response symbol does not match the requested market")
    }
    const price = response?.data?.price
    assertDecimalString({
      value: price,
      field: "lastPrice",
    })
    if (compareDecimal({
      left: price,
      right: "0",
    }) <= 0) {
      throw new RangeError("Last price must be greater than zero")
    }
    return Object.freeze({
      price,
      observedAt: now(),
      source: "LAST_PRICE",
    })
  }
  const response = await request({
    method: "avgPrice",
    params: { symbol },
  })
  return validateAveragePrice({
    data: response?.data,
    avgPriceMins,
    symbol,
  })
}

async function resolvePriceEvidenceForFilter({
  symbol,
  filter,
  referencePrice,
  averagePrices,
  request,
  now,
}) {
  if (referencePrice) {
    return referencePrice
  }
  if (!averagePrices.has(filter.avgPriceMins)) {
    const evidence = await readAveragePrice({
      symbol,
      avgPriceMins: filter.avgPriceMins,
      request,
      now,
    })
    averagePrices.set(filter.avgPriceMins, evidence)
  }
  return averagePrices.get(filter.avgPriceMins)
}

function createFilterPriceBounds({ filter, evidence }) {
  return {
    minPrice: multiplyDecimal({
      left: evidence.price,
      right: filter.lowerMultiplier,
    }),
    maxPrice: multiplyDecimal({
      left: evidence.price,
      right: filter.upperMultiplier,
    }),
    observedAt: evidence.observedAt,
    source: evidence.source,
  }
}

function combineBounds({ bounds }) {
  let minPrice
  let maxPrice
  for (const bound of bounds) {
    minPrice = minPrice === undefined || compareDecimal({
      left: bound.minPrice,
      right: minPrice,
    }) > 0 ? bound.minPrice : minPrice
    maxPrice = maxPrice === undefined || compareDecimal({
      left: bound.maxPrice,
      right: maxPrice,
    }) < 0 ? bound.maxPrice : maxPrice
  }
  return {
    minPrice,
    maxPrice,
  }
}

/**
 * Resolve current normalized side-specific order-price bounds from provider metadata
 * and authoritative live reference-price inputs. Provider DTOs never leave this module.
 *
 * @param {{symbol: string, side: "BUY"|"SELL", exchangeInfo: object, request: Function, now?: Function}} input
 * @returns {Promise<{status: "NOT_APPLICABLE"}|{status: "SUPPORTED", side: string, minPrice: string, maxPrice: string, observedAt: number, source: string}>}
 */
export async function resolveDynamicOrderPriceBounds({
  symbol,
  side,
  exchangeInfo,
  request,
  now = Date.now,
} = {}) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("Dynamic order price bounds require a non-empty symbol")
  }
  validateSide({ side })
  if (typeof request !== "function" || typeof now !== "function") {
    throw new TypeError("Dynamic order price bounds require request and clock functions")
  }
  const matchingMarkets = Array.isArray(exchangeInfo?.symbols)
    ? exchangeInfo.symbols.filter((item) => item.symbol === symbol)
    : []
  if (matchingMarkets.length !== 1) {
    throw new Error(`Dynamic order price bounds could not find market metadata for ${symbol}`)
  }
  const filters = resolveDynamicPriceFilters({
    symbolInfo: matchingMarkets[0],
    side,
  })
  if (filters.length === 0) {
    return Object.freeze({ status: "NOT_APPLICABLE" })
  }
  const referencePrice = await readReferencePrice({
    symbol,
    request,
  })
  const averagePrices = new Map()
  const filterBounds = []
  for (const filter of filters) {
    const evidence = await resolvePriceEvidenceForFilter({
      symbol,
      filter,
      referencePrice,
      averagePrices,
      request,
      now,
    })
    filterBounds.push(createFilterPriceBounds({
      filter,
      evidence,
    }))
  }
  const combined = combineBounds({
    bounds: filterBounds,
  })
  const observedAt = Math.min(...filterBounds.map((bound) => bound.observedAt))
  const sources = new Set(filterBounds.map((bound) => bound.source))
  return Object.freeze({
    status: "SUPPORTED",
    side,
    ...combined,
    observedAt,
    source: sources.size === 1 ? [...sources][0] : "MIXED_REFERENCE_DATA",
  })
}
