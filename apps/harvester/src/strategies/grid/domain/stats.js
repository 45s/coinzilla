import {
  DECIMAL_ROUNDING_MODES,
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  rescaleDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "./calculation-error.js"

function fixDecimal({
  value,
  precision = 4,
}) {
  return rescaleDecimal({
    value: String(value),
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  })
}

function fixTime({ value }) {
  return Number(rescaleDecimal({
    value: String(value),
    scale: 4,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

function validateGridStatsUpdate({
  side,
  price,
  quantity,
  interval,
  baseCommission,
  quoteCommission,
  quoteQuantity,
}) {
  if (side !== "BUY" && side !== "SELL") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Grid stats side must be BUY or SELL",
      context: {
        field: "side",
      },
    })
  }
  try {
    assertDecimalString({
      value: price,
      field: "price",
    })
    assertDecimalString({
      value: quantity,
      field: "quantity",
    })
    assertDecimalString({
      value: interval,
      field: "interval",
    })
    assertDecimalString({
      value: baseCommission,
      field: "baseCommission",
    })
    assertDecimalString({
      value: quoteCommission,
      field: "quoteCommission",
    })
    if (quoteQuantity !== undefined) {
      assertDecimalString({
        value: quoteQuantity,
        field: "quoteQuantity",
      })
    }
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid stats require exact decimal-string price, quantity and interval values",
      context: { field: "quantity" },
    })
  }
}

function validateGridCommissionAmounts({
  baseCommission,
  quoteCommission,
  quoteQuantity,
}) {
  if (
    compareDecimal({
      left: baseCommission,
      right: "0",
    }) < 0 ||
    compareDecimal({
      left: quoteCommission,
      right: "0",
    }) < 0 ||
    (quoteQuantity !== undefined && compareDecimal({
      left: quoteQuantity,
      right: "0",
    }) <= 0)
  ) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid stats commissions must be non-negative exact decimals",
      context: { field: "commission" },
    })
  }
}

function resolveGridQuoteValue({
  side,
  price,
  quantity,
  quoteQuantity,
  baseCommission,
  quoteCommission,
}) {
  const grossQuote = quoteQuantity ?? multiplyDecimal({
    left: price,
    right: quantity,
  })
  const baseCommissionQuoteValue = multiplyDecimal({
    left: price,
    right: baseCommission,
  })
  const totalQuoteCommission = addDecimal({
    left: quoteCommission,
    right: baseCommissionQuoteValue,
  })
  const quoteValue = side === "BUY"
    ? addDecimal({
      left: grossQuote,
      right: totalQuoteCommission,
    })
    : subtractDecimal({
      left: grossQuote,
      right: totalQuoteCommission,
    })
  if (compareDecimal({
    left: quoteValue,
    right: "0",
  }) < 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid SELL commission cannot exceed its gross quote proceeds",
      context: { field: "commission" },
    })
  }
  return quoteValue
}

function calculateGridFillAccounting({
  side,
  price,
  quantity,
  quoteQuantity,
  baseCommission,
  quoteCommission,
}) {
  validateGridCommissionAmounts({
    baseCommission,
    quoteCommission,
    quoteQuantity,
  })
  if (compareDecimal({
    left: baseCommission,
    right: quantity,
  }) >= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid base commission must be smaller than executed quantity",
      context: { field: "baseCommission" },
    })
  }
  return {
    quoteValue: resolveGridQuoteValue({
      side,
      price,
      quantity,
      quoteQuantity,
      baseCommission,
      quoteCommission,
    }),
    netBaseQuantity: side === "BUY"
      ? subtractDecimal({
        left: quantity,
        right: baseCommission,
      })
      : addDecimal({
        left: quantity,
        right: baseCommission,
      }),
  }
}

/** Statistics ported from Farmzilla's classic Grid Stats. */
export class GridStats {
  constructor({ now = Date.now } = {}) {
    this.now = now
    this.startedAt = now()
    this.executedOrders = { buy: 0,
 sell: 0 }
    this.volume = { buy: "0",
 sell: "0" }
    this.assetAmount = "0"
    this.gridProfit = "0"
  }

  get runningTimeInSeconds() {
    return (this.now() - this.startedAt) / 1000
  }

  get value() {
    const { buy,
 sell } = this.volume
    const totalSpend = subtractDecimal({
      left: buy,
      right: sell,
    })
    const seconds = this.runningTimeInSeconds
    const hours = fixTime({ value: seconds / 3600 })
    const minutes = fixTime({ value: (seconds - hours * 3600) / 60 })
    let runningTime
    if (!minutes && !hours) { runningTime = `${seconds} secs` }
    else if (!hours) { runningTime = `${minutes} mins` }
    else { runningTime = `${hours} h and ${minutes} mins` }
    const averagePrice = this.assetAmount === "0"
      ? "0"
      : divideDecimal({
        left: totalSpend,
        right: this.assetAmount,
        scale: 4,
        rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
      })
    const averageLevelProfit = this.executedOrders.sell === 0
      ? "0"
      : divideDecimal({
        left: this.gridProfit,
        right: String(this.executedOrders.sell),
        scale: 4,
        rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
      })
    return {
      runningTime,
      totalSpend: fixDecimal({
        value: totalSpend,
        precision: 2,
      }),
      executedOrders: { ...this.executedOrders },
      volume: Object.fromEntries(Object.entries(this.volume).map(([key, value]) => [
        key,
        fixDecimal({
          value,
          precision: 2,
        }),
      ])),
      assetAmount: fixDecimal({ value: this.assetAmount }),
      averagePrice: fixDecimal({ value: averagePrice }),
      averageLevelProfit: fixDecimal({ value: averageLevelProfit }),
      gridProfit: fixDecimal({ value: this.gridProfit }),
      profit: fixDecimal({
        value: subtractDecimal({
          left: sell,
          right: buy,
        }),
        precision: 2,
      }),
    }
  }

  update({
    side,
    price,
    quantity,
    interval,
    baseCommission = "0",
    quoteCommission = "0",
    quoteQuantity,
  } = {}) {
    validateGridStatsUpdate({
      side,
      price,
      quantity,
      interval,
      baseCommission,
      quoteCommission,
      quoteQuantity,
    })
    const accounting = calculateGridFillAccounting({
      side,
      price,
      quantity,
      quoteQuantity,
      baseCommission,
      quoteCommission,
    })
    const key = side.toLowerCase()
    this.volume[key] = addDecimal({
      left: this.volume[key],
      right: accounting.quoteValue,
    })
    this.assetAmount = side === "BUY"
      ? addDecimal({
        left: this.assetAmount,
        right: accounting.netBaseQuantity,
      })
      : subtractDecimal({
        left: this.assetAmount,
        right: accounting.netBaseQuantity,
      })
    this.executedOrders[key] += 1
    if (side === "SELL") {
      this.gridProfit = addDecimal({
        left: this.gridProfit,
        right: multiplyDecimal({
          left: interval,
          right: quantity,
        }),
      })
    }
  }
}
