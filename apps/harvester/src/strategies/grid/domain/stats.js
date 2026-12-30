import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "./calculation-error.js"

function fix({ value, precision = 4 }) {
  return Number(value.toFixed(precision))
}

/** Statistics ported from Farmzilla's classic Grid Stats. */
export class GridStats {
  constructor({ now = Date.now } = {}) {
    this.now = now
    this.startedAt = now()
    this.executedOrders = { buy: 0,
    sell: 0 }
    this.volume = { buy: 0,
    sell: 0 }
    this.assetAmount = 0
    this.gridProfit = 0
  }

  get runningTimeInSeconds() {
    return (this.now() - this.startedAt) / 1000
  }

  get value() {
    const { buy,
    sell } = this.volume
    const totalSpend = buy - sell
    const seconds = this.runningTimeInSeconds
    const hours = fix({ value: seconds / 3600 })
    const minutes = fix({ value: (seconds - hours * 3600) / 60 })
    let runningTime
    if (!minutes && !hours) { runningTime = `${seconds} secs` }
    else if (!hours) { runningTime = `${minutes} mins` }
    else { runningTime = `${hours} h and ${minutes} mins` }
    return {
      runningTime,
      totalSpend: fix({
        value: totalSpend,
        precision: 2,
      }),
      executedOrders: { ...this.executedOrders },
      volume: Object.fromEntries(Object.entries(this.volume).map(([key,
      value]) => [key,
      fix({
        value,
        precision: 2,
      })])),
      assetAmount: fix({ value: this.assetAmount }),
      averagePrice: this.assetAmount ? fix({ value: totalSpend / this.assetAmount }) : 0,
      averageLevelProfit: this.gridProfit ? fix({ value: this.gridProfit / this.executedOrders.sell }) : 0,
      gridProfit: fix({ value: this.gridProfit }),
      profit: fix({
        value: sell - buy,
        precision: 2,
      }),
    }
  }

  update({ side,
  price,
  quantity,
  interval } = {}) {
    if (side !== "BUY" && side !== "SELL") { throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Grid stats side must be BUY or SELL",
      context: { field: "side" },
    }) }
    const key = side.toLowerCase()
    this.volume[key] += price * quantity
    this.assetAmount += quantity * (side === "BUY" ? 1 : -1)
    this.executedOrders[key] += 1
    if (side === "SELL") { this.gridProfit += interval * quantity }
  }
}
