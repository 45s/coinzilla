import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateInitialBuyPrice } from "../conservative/initial-buy-price.js"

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

function validateOccupiedLevels({ occupiedLevels } = {}) {
  if (!Array.isArray(occupiedLevels)) {
    throw new TypeError("Aggressive grid requires authoritative occupiedLevels")
  }
  const seen = new Set()
  for (const level of occupiedLevels) {
    if (!Number.isSafeInteger(level) || level < 1 || seen.has(level)) {
      throw new RangeError("Aggressive grid occupiedLevels must be unique positive safe integers")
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

function normalizeGridPairAndMarket({
  gridAnchorPrice,
  pairConfig,
  marketRules,
} = {}) {
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Aggressive grid requires pairConfig")
  }
  const values = {
    anchor: normalizeDecimal({
      value: gridAnchorPrice,
      field: "gridAnchorPrice",
    }),
    investment: normalizeDecimal({
      value: pairConfig.investment,
      field: "investment",
    }),
    orderQuantity: normalizeDecimal({
      value: pairConfig.orderQuantity,
      field: "orderQuantity",
    }),
    priceStepPercent: normalizeDecimal({
      value: pairConfig.priceStepPercent,
      field: "priceStepPercent",
    }),
    rules: validateMarketRules({
      marketRules,
    }),
  }
  for (const [field, value] of [
    ["gridAnchorPrice", values.anchor],
    ["investment", values.investment],
    ["orderQuantity", values.orderQuantity],
    ["priceStepPercent", values.priceStepPercent],
  ]) {
    if (compareDecimal({
      left: value,
      right: "0",
    }) <= 0) {
      throw new RangeError(`Aggressive grid ${field} must be positive`)
    }
  }
  if (compareDecimal({
    left: values.priceStepPercent,
    right: "100",
  }) >= 0) {
    throw new RangeError("Aggressive grid priceStepPercent must be less than 100")
  }
  return Object.freeze(values)
}

function normalizeGridLedgerState({
  activeBuyCostBasis,
  reservedQuote,
  reservationStateComplete,
  occupiedLevels,
  feeRate,
} = {}) {
  if (reservationStateComplete !== true) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_RESERVATION_STATE_UNCERTAIN",
    })
  }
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
  return Object.freeze({
    activeBasis,
    existingReservation,
    normalizedFeeRate,
    occupied: validateOccupiedLevels({
      occupiedLevels,
    }),
  })
}

function calculateQuoteCommitment({ price, quantity, feeRate } = {}) {
  const notional = multiplyDecimal({
    left: price,
    right: quantity,
  })
  return addDecimal({
    left: notional,
    right: multiplyDecimal({
      left: notional,
      right: feeRate,
    }),
  })
}

function resolveAvailableBudget({
  investment,
  activeBuyCostBasis,
  reservedQuote,
} = {}) {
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

function createGridOrderForLevel({
  level,
  price,
  quantity,
  rules,
  feeRate,
  availableBudget,
} = {}) {
  const notional = multiplyDecimal({
    left: price,
    right: quantity,
  })
  if (compareDecimal({
    left: notional,
    right: rules.minNotional,
  }) < 0) {
    return {
      stop: true,
      skipped: Object.freeze({
        level,
        reason: "MIN_NOTIONAL",
      }),
    }
  }
  const quoteCommitment = calculateQuoteCommitment({
    price,
    quantity,
    feeRate,
  })
  if (compareDecimal({
    left: quoteCommitment,
    right: availableBudget,
  }) > 0) {
    return {
      stop: true,
      skipped: Object.freeze({
        level,
        reason: "BUDGET_LIMIT",
      }),
    }
  }
  return {
    order: Object.freeze({
      level,
      price,
      quantity,
      quoteCommitment,
    }),
    nextBudget: subtractDecimal({
      left: availableBudget,
      right: quoteCommitment,
    }),
  }
}

/**
 * Plan successive GC-aggressive BUY levels using the same price-step
 * calculation as Conservative: each next level is calculated from the
 * preceding level's price with pairConfig.priceStepPercent and exchange tick.
 *
 * This is a pure planner. It does not submit orders or persist grid state.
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
  const config = normalizeGridPairAndMarket({
    gridAnchorPrice,
    pairConfig,
    marketRules,
  })
  const ledger = normalizeGridLedgerState({
    activeBuyCostBasis,
    reservedQuote,
    reservationStateComplete,
    occupiedLevels,
    feeRate,
  })
  if (ledger.blockers) {
    return ledger
  }
  let availableBudget = resolveAvailableBudget({
    investment: config.investment,
    activeBuyCostBasis: ledger.activeBasis,
    reservedQuote: ledger.existingReservation,
  })
  if (availableBudget === undefined) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED",
    })
  }
  const quantity = roundDecimalToIncrement({
    value: config.orderQuantity,
    increment: config.rules.quantityStepSize,
    direction: "down",
  })
  if (compareDecimal({
    left: quantity,
    right: config.rules.minQuantity,
  }) < 0) {
    return createBlockedPlan({
      blocker: "AGGRESSIVE_GRID_ORDER_QUANTITY_BELOW_MINIMUM",
    })
  }
  const orders = []
  const skippedLevels = []
  let totalReservedQuote = "0"
  let referencePrice = config.anchor
  let level = 0
  while (compareDecimal({
    left: availableBudget,
    right: "0",
  }) > 0) {
    level += 1
    if (!Number.isSafeInteger(level)) {
      throw new RangeError("Aggressive grid level exceeds safe integer range")
    }
    let price
    try {
      price = calculateInitialBuyPrice({
        lastTradePrice: referencePrice,
        priceStepPercent: config.priceStepPercent,
        priceTickSize: config.rules.priceTickSize,
      }).price
    } catch (error) {
      if (error instanceof RangeError &&
        error.message === "Calculated initial BUY price is not positive after tick rounding") {
        break
      }
      throw error
    }
    if (compareDecimal({
      left: price,
      right: referencePrice,
    }) >= 0) {
      return Object.freeze({
        orders: Object.freeze(orders),
        totalReservedQuote,
        remainingBudget: availableBudget,
        skippedLevels: Object.freeze(skippedLevels),
        blockers: Object.freeze(["AGGRESSIVE_GRID_PRICE_STEP_BELOW_TICK"]),
      })
    }
    referencePrice = price
    if (ledger.occupied.has(level)) {
      skippedLevels.push(Object.freeze({
        level,
        reason: "OCCUPIED",
      }))
      continue
    }
    const result = createGridOrderForLevel({
      level,
      price,
      quantity,
      rules: config.rules,
      feeRate: ledger.normalizedFeeRate,
      availableBudget,
    })
    if (result.stop) {
      skippedLevels.push(result.skipped)
      break
    }
    if (result.skipped) {
      skippedLevels.push(result.skipped)
      continue
    }
    orders.push(result.order)
    totalReservedQuote = addDecimal({
      left: totalReservedQuote,
      right: result.order.quoteCommitment,
    })
    availableBudget = result.nextBudget
  }
  return Object.freeze({
    orders: Object.freeze(orders),
    totalReservedQuote,
    remainingBudget: availableBudget,
    skippedLevels: Object.freeze(skippedLevels),
    blockers: Object.freeze([]),
  })
}
