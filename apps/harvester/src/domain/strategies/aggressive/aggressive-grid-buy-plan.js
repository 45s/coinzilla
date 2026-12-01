import {
  addDecimal,
  applyPercentageChange,
  assertDecimalString,
  compareDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"

export const AGGRESSIVE_MAX_GRID_DEPTH = 20

function normalizeDecimal({ value, field } = {}) {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new TypeError(`Aggressive grid ${field} must be a decimal string or number`)
  }
  const normalized = String(value)
  assertDecimalString({
    value: normalized,
    field: `Aggressive grid ${field}`,
  })
  return normalized
}

function validateGridDepth({ gridDepth, priceStepPercent } = {}) {
  if (!Number.isInteger(gridDepth) ||
    gridDepth < 1 ||
    gridDepth > AGGRESSIVE_MAX_GRID_DEPTH) {
    throw new RangeError(`Aggressive gridDepth must be an integer from 1 to ${AGGRESSIVE_MAX_GRID_DEPTH}`)
  }
  const totalGridPercent = multiplyDecimal({
    left: priceStepPercent,
    right: String(gridDepth),
  })
  if (compareDecimal({
    left: totalGridPercent,
    right: "100",
  }) >= 0) {
    throw new RangeError("Aggressive grid depth and price step must keep every price level positive")
  }
}

function validateMarketRules({ marketRules } = {}) {
  if (!marketRules || typeof marketRules !== "object" || Array.isArray(marketRules)) {
    throw new TypeError("Aggressive grid requires exchange market rules")
  }
  const normalized = {
    priceTickSize: normalizeDecimal({
      value: marketRules.priceTickSize,
      field: "priceTickSize",
    }),
    quantityStepSize: normalizeDecimal({
      value: marketRules.quantityStepSize,
      field: "quantityStepSize",
    }),
    minQuantity: normalizeDecimal({
      value: marketRules.minQuantity,
      field: "minQuantity",
    }),
    minNotional: normalizeDecimal({
      value: marketRules.minNotional,
      field: "minNotional",
    }),
  }
  for (const field of ["priceTickSize", "quantityStepSize", "minQuantity"]) {
    if (compareDecimal({
      left: normalized[field],
      right: "0",
    }) <= 0) {
      throw new RangeError(`Aggressive grid ${field} must be positive`)
    }
  }
  if (compareDecimal({
    left: normalized.minNotional,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive grid minNotional cannot be negative")
  }
  return Object.freeze(normalized)
}

function validateOccupiedLevels({ occupiedLevels, gridDepth } = {}) {
  if (!Array.isArray(occupiedLevels)) {
    throw new TypeError("Aggressive grid requires authoritative occupiedLevels")
  }
  const seen = new Set()
  for (const level of occupiedLevels) {
    if (!Number.isInteger(level) || level < 1 || level > gridDepth || seen.has(level)) {
      throw new RangeError("Aggressive grid occupiedLevels must be unique valid levels within gridDepth")
    }
    seen.add(level)
  }
  return seen
}

function createBlockedPlan({ blocker } = {}) {
  return Object.freeze({
    orders: Object.freeze([]),
    totalReservedQuote: "0",
    remainingBudget: "0",
    skippedLevels: Object.freeze([]),
    blockers: Object.freeze([blocker]),
  })
}

function calculateGridLevelPrice({
  gridAnchorPrice,
  priceStepPercent,
  level,
  priceTickSize,
} = {}) {
  const levelPercent = multiplyDecimal({
    left: priceStepPercent,
    right: String(level),
  })
  const unroundedPrice = applyPercentageChange({
    value: gridAnchorPrice,
    percent: `-${levelPercent}`,
  })
  return roundDecimalToIncrement({
    value: unroundedPrice,
    increment: priceTickSize,
    direction: "down",
  })
}

function calculateQuoteCommitment({ price, quantity, feeRate } = {}) {
  const notional = multiplyDecimal({
    left: price,
    right: quantity,
  })
  const feeReserve = multiplyDecimal({
    left: notional,
    right: feeRate,
  })
  return addDecimal({
    left: notional,
    right: feeReserve,
  })
}

function validateGridBudget({ investment, activeBuyCostBasis, reservedQuote } = {}) {
  const committedQuote = addDecimal({
    left: activeBuyCostBasis,
    right: reservedQuote,
  })
  if (compareDecimal({
    left: committedQuote,
    right: investment,
  }) > 0) {
    return undefined
  }
  return subtractDecimal({
    left: investment,
    right: committedQuote,
  })
}

/**
 * Create bounded, non-submitting GC-aggressive GRID BUY plans.
 *
 * Grid levels are anchored to the persisted gridAnchorPrice. Level n is
 * anchor * (1 - n * priceStepPercent / 100), with percentage-point semantics
 * and downward tick rounding. Each level uses the configured orderQuantity
 * rounded down to quantityStepSize. A plan reserves quote notional plus the
 * supplied quote-equivalent feeRate. Existing active BUY basis and authoritative
 * outstanding BUY reservations are deducted before planning. No partial order
 * is shrunk to fit the budget.
 */
export function createAggressiveGridBuyPlan({
  mode,
  gridAnchorPrice,
  pairConfig,
  activeBuyCostBasis,
  reservedQuote,
  reservationStateComplete,
  occupiedLevels,
  feeRate,
  marketRules,
} = {}) {
  if (mode === "RECOVERY") {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_RECOVERY_ACTIVE",
    })
  }
  if (mode !== "GRID") {
    throw new TypeError("Aggressive grid planner mode must be GRID or RECOVERY")
  }
  if (reservationStateComplete !== true) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_RESERVATION_STATE_UNCERTAIN",
    })
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Aggressive grid requires pairConfig")
  }

  const gridDepth = pairConfig.gridDepth
  const anchor = normalizeDecimal({
    value: gridAnchorPrice,
    field: "gridAnchorPrice",
  })
  const investment = normalizeDecimal({
    value: pairConfig.investment,
    field: "investment",
  })
  const orderQuantity = normalizeDecimal({
    value: pairConfig.orderQuantity,
    field: "orderQuantity",
  })
  const priceStepPercent = normalizeDecimal({
    value: pairConfig.priceStepPercent,
    field: "priceStepPercent",
  })
  const activeBasis = normalizeDecimal({
    value: activeBuyCostBasis,
    field: "activeBuyCostBasis",
  })
  const existingReservation = normalizeDecimal({
    value: reservedQuote,
    field: "reservedQuote",
  })
  const normalizedFeeRate = normalizeDecimal({
    value: feeRate,
    field: "feeRate",
  })
  const rules = validateMarketRules({
    marketRules,
  })
  validateGridDepth({
    gridDepth,
    priceStepPercent,
  })
  const occupied = validateOccupiedLevels({
    occupiedLevels,
    gridDepth,
  })

  for (const [field, value] of [
    ["gridAnchorPrice", anchor],
    ["investment", investment],
    ["orderQuantity", orderQuantity],
    ["priceStepPercent", priceStepPercent],
  ]) {
    if (compareDecimal({
      left: value,
      right: "0",
    }) <= 0) {
      throw new RangeError(`Aggressive grid ${field} must be positive`)
    }
  }
  if (compareDecimal({
    left: activeBasis,
    right: "0",
  }) < 0 ||
    compareDecimal({
    left: existingReservation,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive grid active basis and reserved quote cannot be negative")
  }
  if (compareDecimal({
    left: normalizedFeeRate,
    right: "0",
  }) < 0 ||
    compareDecimal({
    left: normalizedFeeRate,
    right: "1",
  }) >= 0) {
    throw new RangeError("Aggressive grid feeRate must be in the range [0, 1)")
  }

  const initialBudget = validateGridBudget({
    investment,
    activeBuyCostBasis: activeBasis,
    reservedQuote: existingReservation,
  })
  if (initialBudget === undefined) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED",
    })
  }

  const quantity = roundDecimalToIncrement({
    value: orderQuantity,
    increment: rules.quantityStepSize,
    direction: "down",
  })
  if (compareDecimal({
    left: quantity,
    right: rules.minQuantity,
  }) < 0) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_ORDER_QUANTITY_BELOW_MINIMUM",
    })
  }

  const orders = []
  const skippedLevels = []
  let availableBudget = initialBudget
  let totalReservedQuote = "0"
  for (let level = 1; level <= gridDepth; level += 1) {
    if (occupied.has(level)) {
      skippedLevels.push(Object.freeze({
        level,
        reason: "OCCUPIED",
      }))
      continue
    }
    const price = calculateGridLevelPrice({
      gridAnchorPrice: anchor,
      priceStepPercent,
      level,
      priceTickSize: rules.priceTickSize,
    })
    if (compareDecimal({
      left: price,
      right: "0",
    }) <= 0) {
      skippedLevels.push(Object.freeze({
        level,
        reason: "PRICE_ROUNDED_TO_ZERO",
      }))
      break
    }
    const notional = multiplyDecimal({
      left: price,
      right: quantity,
    })
    if (compareDecimal({
      left: notional,
      right: rules.minNotional,
    }) < 0) {
      skippedLevels.push(Object.freeze({
        level,
        reason: "MIN_NOTIONAL",
      }))
      break
    }
    const quoteCommitment = calculateQuoteCommitment({
      price,
      quantity,
      feeRate: normalizedFeeRate,
    })
    if (compareDecimal({
      left: quoteCommitment,
      right: availableBudget,
    }) > 0) {
      skippedLevels.push(Object.freeze({
        level,
        reason: "BUDGET_LIMIT",
      }))
      continue
    }
    orders.push(Object.freeze({
      level,
      price,
      quantity,
      quoteCommitment,
    }))
    totalReservedQuote = addDecimal({
      left: totalReservedQuote,
      right: quoteCommitment,
    })
    availableBudget = subtractDecimal({
      left: availableBudget,
      right: quoteCommitment,
    })
  }

  return Object.freeze({
    orders: Object.freeze(orders),
    totalReservedQuote,
    remainingBudget: availableBudget,
    skippedLevels: Object.freeze(skippedLevels),
    blockers: Object.freeze([]),
  })
}
