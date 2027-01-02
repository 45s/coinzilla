import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  maxDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "./calculation-error.js"


/**
 * Pure calculations ported from Farmzilla Grid helpers.
 * Keep this strategy independent from Coin Grabber, including Aggressive.
 */

/** Resolve the configured level that owns an order price, including the upper SELL boundary. */
export function resolveGridOrderLevel({ levelsInfo, side, price } = {}) {
  if (!(levelsInfo instanceof Map)) {
    throw new TypeError("levelsInfo must be a Map")
  }
  const exactLevel = levelsInfo.get(price)
  if (exactLevel) {
    return exactLevel
  }
  if (side !== "SELL") {
    return undefined
  }
  return [...levelsInfo.values()].find((level) => level.sellPrice === price)
}

function validateReplacementOrderShape({
    executedOrder,
    settings,
  }) {
  if (!executedOrder || !settings || !(settings.levelsInfo instanceof Map)) {
    throw new TypeError("Executed order and valid grid settings are required")
  }
}

function assertReplacementDecimalStrings({ price, quantity, commission, quoteCommission, quoteQuantity }) {
  try {
    assertDecimalString({
      value: price,
      field: "price",
    })
    assertDecimalString({
      value: quantity,
      field: "quantity",
    })
    for (const [field, value] of [["commission", commission], ["quoteCommission", quoteCommission], ["quoteQuantity", quoteQuantity]]) {
      if (value !== undefined) {
        assertDecimalString({
        value,
        field,
      })
      }
    }
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Executed order financial values must be valid decimal strings",
      context: {
        field: "price",
      },
    })
  }
}

function assertPositiveReplacementValues({ price, quantity, commission, quoteCommission, quoteQuantity }) {
  if (compareDecimal({
    left: price,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Executed order price must be greater than zero",
      context: {
        field: "price",
      },
    })
  }
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Executed order quantity must be greater than zero",
      context: {
        field: "quantity",
      },
    })
  }
  if (quoteQuantity !== undefined && compareDecimal({
    left: quoteQuantity,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Executed quote quantity must be greater than zero",
      context: { field: "quoteQuantity" },
    })
  }
  for (const [field, value] of [["commission", commission], ["quoteCommission", quoteCommission]]) {
    if (value !== undefined && compareDecimal({
      left: value,
      right: "0",
    }) < 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Executed order commission must be non-negative",
      context: { field },
    })
    }
  }
}

function validateSellCommissionProceeds({
  side,
  price,
  quantity,
  commission,
  quoteCommission,
  quoteQuantity,
}) {
  if (side !== "SELL") {
    return
  }
  const grossQuote = quoteQuantity ?? multiplyDecimal({
    left: price,
    right: quantity,
  })
  const executionPrice = quoteQuantity === undefined
    ? price
    : divideDecimal({
      left: quoteQuantity,
      right: quantity,
      scale: 36,
      rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
    })
  const baseCommissionQuoteValue = multiplyDecimal({
    left: executionPrice,
    right: commission ?? "0",
  })
  const totalCommissionQuoteValue = addDecimal({
    left: quoteCommission ?? "0",
    right: baseCommissionQuoteValue,
  })
  if (compareDecimal({
    left: grossQuote,
    right: totalCommissionQuoteValue,
  }) < 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid SELL commissions cannot exceed gross quote proceeds",
      context: {
        field: "commission",
      },
    })
  }
}

function validateReplacementOrderValues({ side, price, quantity, commission, quoteCommission, quoteQuantity }) {
  if (side !== "BUY" && side !== "SELL") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Executed order side must be BUY or SELL",
      context: {
        field: "side",
      },
    })
  }
  if (typeof price !== "string" || typeof quantity !== "string" ||
      (commission !== undefined && typeof commission !== "string") ||
      (quoteCommission !== undefined && typeof quoteCommission !== "string") ||
      (quoteQuantity !== undefined && typeof quoteQuantity !== "string")) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Executed order price, quantity and commission must be exact decimal strings",
      context: {
        field: "price",
      },
    })
  }
  assertReplacementDecimalStrings({
    price,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
  })
  assertPositiveReplacementValues({
    price,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
  })
}

function resolveReplacementLevel({
  settings,
  side,
  price,
}) {
  const levelInfo = resolveGridOrderLevel({
    levelsInfo: settings.levelsInfo,
    side,
    price,
  })
  if (!levelInfo) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.ORDER_LEVEL_NOT_CONFIGURED,
      message: `Executed price ${price} is not a configured grid level`,
      context: { price },
    })
  }
  const boundaryBuyPrice = side === "SELL" && !settings.levelsInfo.has(price)
    ? [...settings.levelsInfo.keys()].at(-1)
    : undefined
  return {
    levelInfo,
    boundaryBuyPrice,
  }
}

function validateReplacementInput({
  executedOrder,
  settings,
}) {
  validateReplacementOrderShape({
    executedOrder,
    settings,
  })
  const { side,
 commission,
 quoteCommission,
 quoteQuantity,
 price,
 quantity } = executedOrder
  validateReplacementOrderValues({
    side,
    price,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
  })
  validateSellCommissionProceeds({
    side,
    price,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
  })
  const { levelInfo,
 boundaryBuyPrice } = resolveReplacementLevel({
    settings,
    side,
    price,
  })
  return {
    side,
    commission: commission ?? "0",
    quoteCommission: quoteCommission ?? "0",
    quoteQuantity,
    price,
    quantity,
    levelInfo,
    boundaryBuyPrice,
  }
}

function calculateNetQuantity({
  side,
  quantity,
  commission,
  feeRate,
  quantityPrecision,
}) {
  if (compareDecimal({
    left: commission,
    right: quantity,
  }) >= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.NET_QUANTITY_NOT_POSITIVE,
      message: "Base commission must be smaller than executed base quantity",
      context: {
        field: "quantityAfterCommission",
      },
    })
  }
  const availableBaseQuantity = side === "BUY"
    ? subtractDecimal({
      left: quantity,
      right: commission,
    })
    : addDecimal({
      left: quantity,
      right: commission,
    })
  const feeMultiplier = side === "BUY"
    ? addDecimal({
      left: "1",
      right: feeRate,
    })
    : subtractDecimal({
      left: "1",
      right: feeRate,
    })
  const netQuantity = divideDecimal({
    left: availableBaseQuantity,
    right: feeMultiplier,
    scale: quantityPrecision,
    rounding: side === "BUY"
      ? DECIMAL_ROUNDING_MODES.TOWARD_ZERO
      : DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  if (compareDecimal({
    left: netQuantity,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.NET_QUANTITY_NOT_POSITIVE,
      message: "Fee-adjusted Grid base quantity must be greater than zero",
      context: {
        field: "quantityAfterCommission",
      },
    })
  }
  return netQuantity
}
function resolveMinimumPriceIncrement(pricePrecision) {
  return pricePrecision === 0
    ? "1"
    : `0.${"0".repeat(pricePrecision - 1)}1`
}

function logGridBuyCommissionEvidence({ side, commission, quoteCommission, executedOrder, logger }) {
  if (side !== "BUY") {
    return
  }
  const hasBaseCommission = compareDecimal({
    left: commission,
    right: "0",
  }) > 0
  const hasQuoteCommission = compareDecimal({
    left: quoteCommission,
    right: "0",
  }) > 0
  if (hasBaseCommission || hasQuoteCommission) {
    logger?.debug?.({
      message: "GRID_ORDER_TRACE fill.buy_commission_evidence",
      symbol: executedOrder.symbol,
      side,
      orderId: executedOrder.orderId ?? executedOrder.id,
      commission,
      quoteCommission,
      reasonCode: "GRID_BUY_COMMISSION_EVIDENCE_APPLIED",
      REASON: "REASON: The canonical BUY fill includes base and/or quote commission; actual commission evidence is included in fee-aware replacement accounting.",
    })
  }
}

function resolveGridBuyCost({ price, quantity, quoteQuantity, quoteCommission, feeRate }) {
  const grossBuyCost = quoteQuantity ?? multiplyDecimal({
    left: price,
    right: quantity,
  })
  const estimatedBuyFee = multiplyDecimal({
    left: grossBuyCost,
    right: feeRate,
  })
  const buyFee = maxDecimal({
    left: estimatedBuyFee,
    right: quoteCommission,
  })
  return addDecimal({
    left: grossBuyCost,
    right: buyFee,
  })
}

function resolveMinimumProfitableGridSellPrice({ totalBuyCost, adjustedQuantity, feeRate, pricePrecision }) {
  const sellFeeRetention = subtractDecimal({
    left: "1",
    right: feeRate,
  })
  const netSellableQuantity = multiplyDecimal({
    left: adjustedQuantity,
    right: sellFeeRetention,
  })
  const breakEvenPrice = divideDecimal({
    left: totalBuyCost,
    right: netSellableQuantity,
    scale: pricePrecision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  })
  // One additional market tick ensures the planned SELL is strictly profitable,
  // rather than merely equal to rounded break-even.
  return addDecimal({
    left: breakEvenPrice,
    right: resolveMinimumPriceIncrement(pricePrecision),
  })
}

function calculateReplacementPrice({
  side,
  commission,
  quoteCommission,
  quoteQuantity,
  price,
  quantity,
  adjustedQuantity,
  pricePrecision,
  feeRate,
  levelInfo,
  boundaryBuyPrice,
  executedOrder,
  logger,
}) {
  const { buyPrice, sellPrice } = levelInfo
  if (side !== "BUY") {
    return boundaryBuyPrice ?? buyPrice
  }
  logGridBuyCommissionEvidence({
    side,
    commission,
    quoteCommission,
    executedOrder,
    logger,
  })
  const totalBuyCost = resolveGridBuyCost({
    price,
    quantity,
    quoteQuantity,
    quoteCommission,
    feeRate,
  })
  const minimumProfitablePrice = resolveMinimumProfitableGridSellPrice({
    totalBuyCost,
    adjustedQuantity,
    feeRate,
    pricePrecision,
  })
  return maxDecimal({
    left: sellPrice,
    right: minimumProfitablePrice,
  })
}

/**
 * Require an explicit validated fee reserve before calculating a replacement.
 * Missing policy must never silently become a zero-fee trade.
 */
function resolveGridFeeRate(settings) {
  const feeRate = settings.fees?.reservedRate
  try {
    assertDecimalString({
      value: feeRate,
      field: "feeRate",
    })
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid requires validated makerRate and takerRate fee configuration",
      context: {
        field: "fees",
      },
    })
  }
  if (compareDecimal({
    left: feeRate,
    right: "0",
  }) < 0 ||
      compareDecimal({
        left: feeRate,
        right: "1",
      }) >= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid fee reserve must be in the range [0, 1)",
      context: {
        field: "fees",
      },
    })
  }
  return feeRate
}

/** Farmzilla parity: opposite side at the paired level; deduct base commission. */
export function calculateGridReplacementOrder({
  executedOrder,
  settings,
  logger = { debug() {} },
} = {}) {
  const validated = validateReplacementInput({
    executedOrder,
    settings,
  })
  const feeRate = resolveGridFeeRate(settings)
  const adjustedQuantity = calculateNetQuantity({
    side: validated.side,
    quantity: validated.quantity,
    commission: validated.commission,
    feeRate,
    quantityPrecision: settings.quantityPrecision,
  })
  const price = calculateReplacementPrice({
    ...validated,
    adjustedQuantity,
    feeRate,
    pricePrecision: settings.pricePrecision,
    executedOrder,
    logger,
  })
  return {
    side: validated.side === "BUY" ? "SELL" : "BUY",
    price,
    quantity: adjustedQuantity,
  }
}
/** Return configured BUY levels strictly below current price, highest first. */
export function findGridBuyPriceLevels({ currentPrice,
levelsInfo } = {}) {
  if (!(levelsInfo instanceof Map)) {
    throw new TypeError("levelsInfo must be a Map")
  }
  assertDecimalString({
    value: currentPrice,
    field: "currentPrice",
  })
  const prices = []
  for (const configuredPrice of [...levelsInfo.keys()].reverse()) {
    if (compareDecimal({
      left: configuredPrice,
      right: currentPrice,
    }) < 0) {
      prices.push(configuredPrice)
    }
  }
  return prices
}
