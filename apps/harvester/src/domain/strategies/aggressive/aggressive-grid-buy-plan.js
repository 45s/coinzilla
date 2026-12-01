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

function normalizeGridPairAndMarket({ gridAnchorPrice, pairConfig, marketRules } = {}) {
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

function resolveAvailableBudget({ investment, activeBuyCostBasis, reservedQuote } = {}) {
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

function resolveNextGridPrice({ referencePrice, config } = {}) {
  try {
    const { price } = calculateInitialBuyPrice({
      lastTradePrice: referencePrice,
      priceStepPercent: config.priceStepPercent,
      priceTickSize: config.rules.priceTickSize,
    })
    if (compareDecimal({
      left: price,
      right: referencePrice,
    }) >= 0) {
      return {
        stop: true,
        blocker: "AGGRESSIVE_GRID_PRICE_STEP_BELOW_TICK",
      }
    }
    return {
      price,
    }
  } catch (error) {
    if (error instanceof RangeError &&
      error.message === "Calculated initial BUY price is not positive after tick rounding") {
      return {
        stop: true,
      }
    }
    throw error
  }
}

function createGridLevelResult({ level, price, quantity, config, ledger, availableBudget } = {}) {
  if (ledger.occupied.has(level)) {
    return {
      skipped: Object.freeze({
        level,
        reason: "OCCUPIED",
      }),
    }
  }
  return createGridOrderForLevel({
    level,
    price,
    quantity,
    rules: config.rules,
    feeRate: ledger.normalizedFeeRate,
    availableBudget,
  })
}

function createGridPlanState({ initialBudget, anchor } = {}) {
  return {
    orders: [],
    skippedLevels: [],
    totalReservedQuote: "0",
    availableBudget: initialBudget,
    referencePrice: anchor,
    level: 0,
    blocker: undefined,
  }
}

function appendGridLevelResult({ state, result } = {}) {
  if (result.skipped) {
    state.skippedLevels.push(result.skipped)
    return result.stop === true
  }
  state.orders.push(result.order)
  state.totalReservedQuote = addDecimal({
    left: state.totalReservedQuote,
    right: result.order.quoteCommitment,
  })
  state.availableBudget = result.nextBudget
  return false
}

function planGridLevels({ config, ledger, quantity, initialBudget } = {}) {
  const state = createGridPlanState({
    initialBudget,
    anchor: config.anchor,
  })
  while (compareDecimal({
    left: state.availableBudget,
    right: "0",
  }) > 0) {
    state.level += 1
    if (!Number.isSafeInteger(state.level)) {
      throw new RangeError("Aggressive grid level exceeds safe integer range")
    }
    const next = resolveNextGridPrice({
      referencePrice: state.referencePrice,
      config,
    })
    if (next.stop) {
      state.blocker = next.blocker
      break
    }
    state.referencePrice = next.price
    const result = createGridLevelResult({
      level: state.level,
      price: next.price,
      quantity,
      config,
      ledger,
      availableBudget: state.availableBudget,
    })
    if (appendGridLevelResult({
      state,
      result,
    })) {
      break
    }
  }
  return Object.freeze({
    orders: Object.freeze(state.orders),
    totalReservedQuote: state.totalReservedQuote,
    remainingBudget: state.availableBudget,
    skippedLevels: Object.freeze(state.skippedLevels),
    blockers: Object.freeze(state.blocker ? [state.blocker] : []),
  })
}

function resolveGridBudgetAndQuantity({ config, ledger } = {}) {
  const initialBudget = resolveAvailableBudget({
    investment: config.investment,
    activeBuyCostBasis: ledger.activeBasis,
    reservedQuote: ledger.existingReservation,
  })
  if (initialBudget === undefined) {
    return {
      blockedPlan: createBlockedPlan({
        blocker: "AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED",
      }),
    }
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
    return {
      blockedPlan: createBlockedPlan({
        blocker: "AGGRESSIVE_GRID_ORDER_QUANTITY_BELOW_MINIMUM",
      }),
    }
  }
  return {
    initialBudget,
    quantity,
  }
}

function resolveAggressiveGridPlanInputs({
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
    return {
      blockedPlan: createBlockedPlan({
        blocker: "AGGRESSIVE_RECOVERY_ACTIVE",
      }),
    }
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
    return {
      blockedPlan: ledger,
    }
  }
  return {
    config,
    ledger,
    ...resolveGridBudgetAndQuantity({
      config,
      ledger,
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
export function createAggressiveGridBuyPlan(input = {}) {
  const resolved = resolveAggressiveGridPlanInputs(input)
  if (resolved.blockedPlan) {
    return resolved.blockedPlan
  }
  return planGridLevels(resolved)
}
