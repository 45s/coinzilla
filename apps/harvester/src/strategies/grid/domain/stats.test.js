import test from "node:test"
import assert from "node:assert/strict"
import { GridStats } from "./stats.js"
import {
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "./calculation-error.js"

test("classic grid stats track filled volume, inventory, profit and order counts", () => {
  const stats = new GridStats({ now: () => 12_000 })
  stats.update({ side: "BUY",
  price: "10",
  quantity: "2",
  interval: "1" })
  stats.update({ side: "SELL",
  price: "11",
  quantity: "2",
  interval: "1" })
  assert.deepEqual(stats.value,
  {
    runningTime: "0 secs",
    totalSpend: "-2.00",
    executedOrders: {
      buy: 1,
      sell: 1,
    },
    volume: {
      buy: "20.00",
      sell: "22.00",
    },
    assetAmount: "0.0000",
    averagePrice: "0.0000",
    averageLevelProfit: "2.0000",
    gridProfit: "2.0000",
    profit: "2.00",
  })
})

test("classic grid stats expose valid zero-valued snapshots before the first fill", () => {
  const stats = new GridStats({ now: () => 12_000 })
  assert.deepEqual(stats.value, {
    runningTime: "0 secs",
    totalSpend: "0.00",
    executedOrders: {
      buy: "0.00",
      sell: "0.00",
    },
    volume: {
      buy: 0,
      sell: 0,
    },
    assetAmount: "0.0000",
    averagePrice: "0.0000",
    averageLevelProfit: "0.0000",
    gridProfit: "0.0000",
    profit: "0.00",
  })
})

test("classic grid stats reject unknown execution sides", () => {
  const stats = new GridStats()
  assert.throws(() => stats.update({ side: "CANCEL",
  price: "10",
  quantity: "1",
  interval: "1" }),
  (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE)
})


test("grid stats preserve large exact decimal values without Number precision loss", () => {
  const stats = new GridStats({ now: () => 12_000 })
  stats.update({
    side: "BUY",
    price: "9007199254740993.12",
    quantity: "1",
    interval: "0.00000001",
  })

  assert.equal(stats.value.totalSpend, "9007199254740993.12",
    "Large quote spend must remain exact after display-scale rounding.")
  assert.equal(stats.value.volume.buy, "9007199254740993.12",
    "Large BUY volume must not be coerced through JavaScript Number.")
  assert.equal(stats.value.averagePrice, "9007199254740993.1200",
    "Average price must retain the exact decimal value at its configured scale.")
})
