import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"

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
    investmentLimit: normalizeDecimal({
      value: pairConfig.investmentLimit,
      field: "investmentLimit",
    }),
    orderQuantity: normalizeDecimal({
      value: pairConfig.orderQuantity,
      field: "orderQuantity",
    }),
    priceStepPercent: normalizeDecimal({
      value: pairConfig.priceStepPercent,
      field: "priceStepPercent",
    }),
    gridDepth: pairConfig.gridDepth,
    rules: validateMarketRules({
      marketRules,
    }),
  }
  for (const [field, value] of [
    ["gridAnchorPrice", values.anchor],
    ["investmentLimit", values.investmentLimit],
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
  if (!Number.isSafeInteger(values.gridDepth) || values.gridDepth < 1 || values.gridDepth > 20) {
    throw new RangeError("Aggressive grid gridDepth must be an integer from 1 to 20")
  }
  if (compareDecimal({
    left: multiplyDecimal({
      left: String(values.gridDepth),
      right: values.priceStepPercent,
    }),
    right: "100",
  }) >= 0) {
    throw new RangeError("Aggressive grid gridDepth multiplied by priceStepPercent must be less than 100")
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

function resolveAvailableBudget({ investmentLimit, activeBuyCostBasis, reservedQuote } = {}) {
  const committedQuote = addDecimal({
    left: activeBuyCostBasis,
    right: reservedQuote,
  })
  if (compareDecimal({
    left: committedQuote,
    right: investmentLimit,
  }) > 0) {
    return undefined
  }
  return subtractDecimal({
    left: investmentLimit,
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
      quoteFeeRate: feeRate,
      quoteCommitment,
    }),
    nextBudget: subtractDecimal({
      left: availableBudget,
      right: quoteCommitment,
    }),
  }
}

function calculateFixedAnchorGridPrice({ level, config } = {}) {
  const percentageRemaining = subtractDecimal({
    left: "100",
    right: multiplyDecimal({
      left: String(level),
      right: config.priceStepPercent,
    }),
  })
  const unroundedPrice = divideDecimal({
    left: multiplyDecimal({
      left: config.anchor,
      right: percentageRemaining,
    }),
    right: "100",
    scale: 36,
    rounding: "toward-zero",
  })
  return roundDecimalToIncrement({
    value: unroundedPrice,
    increment: config.rules.priceTickSize,
    direction: "down",
  })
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
  for (let level = 1; level <= config.gridDepth; level += 1) {
    if (compareDecimal({
      left: state.availableBudget,
      right: "0",
    }) <= 0) {
      break
    }
    state.level = level
    const price = calculateFixedAnchorGridPrice({
      level,
      config,
    })
    const result = createGridLevelResult({
      level,
      price,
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
    blockers: Object.freeze([]),
  })
}

function resolveGridBudgetAndQuantity({ config, ledger } = {}) {
  const initialBudget = resolveAvailableBudget({
    investmentLimit: config.investmentLimit,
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
 * Plan bounded GC-aggressive BUY levels from one fixed cycle anchor.
 * Level n is anchor * (1 - n * priceStepPercent / 100), rounded down to tick.
 * This is a pure planner; it does not submit orders or persist grid state.
 */
export function createAggressiveGridBuyPlan(input = {}) {
  const resolved = resolveAggressiveGridPlanInputs(input)
  if (resolved.blockedPlan) {
    return resolved.blockedPlan
  }
  return planGridLevels(resolved)
}
