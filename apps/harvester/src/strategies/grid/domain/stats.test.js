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
    totalSpend: -2,
    executedOrders: {
      buy: 1,
      sell: 1,
    },
    volume: {
      buy: 20,
      sell: 22,
    },
    assetAmount: 0,
    averagePrice: 0,
    averageLevelProfit: 2,
    gridProfit: 2,
    profit: 2,
  })
})

test("classic grid stats expose valid zero-valued snapshots before the first fill", () => {
  const stats = new GridStats({ now: () => 12_000 })
  assert.deepEqual(stats.value, {
    runningTime: "0 secs",
    totalSpend: 0,
    executedOrders: {
      buy: 0,
      sell: 0,
    },
    volume: {
      buy: 0,
      sell: 0,
    },
    assetAmount: 0,
    averagePrice: 0,
    averageLevelProfit: 0,
    gridProfit: 0,
    profit: 0,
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
