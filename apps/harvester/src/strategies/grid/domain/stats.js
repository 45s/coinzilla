import {
  DECIMAL_ROUNDING_MODES,
  addDecimal,
  assertDecimalString,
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

function validateGridStatsUpdate({ side, price, quantity, interval }) {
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
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid stats require exact decimal-string price, quantity and interval values",
      context: { field: "quantity" },
    })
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
  } = {}) {
    validateGridStatsUpdate({
      side,
      price,
      quantity,
      interval,
    })
    const key = side.toLowerCase()
    this.volume[key] = addDecimal({
      left: this.volume[key],
      right: multiplyDecimal({
        left: price,
        right: quantity,
      }),
    })
    this.assetAmount = side === "BUY"
      ? addDecimal({
        left: this.assetAmount,
        right: quantity,
      })
      : subtractDecimal({
        left: this.assetAmount,
        right: quantity,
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
