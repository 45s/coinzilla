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
    totalSpend: "-2",
    executedOrders: {
      buy: 1,
      sell: 1,
    },
    volume: {
      buy: "20",
      sell: "22",
    },
    assetAmount: "0",
    averagePrice: "0",
    averageLevelProfit: "2",
    gridProfit: "2",
    profit: "2",
  })
})


test("Grid stats report net quote PNL after actual base- and quote-asset commissions", () => {
  const stats = new GridStats({ now: () => 12_000 })
  stats.update({
    side: "BUY",
    price: "10",
    quantity: "2",
    interval: "1",
    baseCommission: "0.01",
    quoteCommission: "0.02",
  })
  stats.update({
    side: "SELL",
    price: "11",
    quantity: "1.99",
    interval: "1",
    quoteCommission: "0.02",
  })

  assert.equal(stats.value.volume.buy, "20.12")
  assert.equal(stats.value.volume.sell, "21.87")
  assert.equal(stats.value.assetAmount, "0")
  assert.equal(stats.value.profit, "1.75",
    "Displayed realized profit must subtract actual commissions instead of reporting gross spread.")
})



test("Grid stats account base-asset commission debits on both BUY and SELL fills", () => {
  const stats = new GridStats({ now: () => 12_000 })
  stats.update({
    side: "BUY",
    price: "14",
    quantity: "1.10",
    quoteQuantity: "15.4",
    interval: "2",
    baseCommission: "0.0011",
  })
  stats.update({
    side: "SELL",
    price: "16",
    quantity: "1.09",
    quoteQuantity: "17.44",
    interval: "2",
    baseCommission: "0.0011",
  })

  assert.equal(stats.value.assetAmount, "0.0078",
    "SELL base commission is an additional base debit; the Grid must not overstate remaining inventory.")
  assert.equal(stats.value.volume.buy, "15.4154")
  assert.equal(stats.value.volume.sell, "17.4224")
  assert.equal(stats.value.profit, "2.007")
})

test("Grid stats use canonical quote notional instead of limit-price estimates", () => {
  const stats = new GridStats({ now: () => 12_000 })
  stats.update({
    side: "BUY",
    price: "11.1",
    quantity: "2",
    quoteQuantity: "22.2",
    interval: "1",
    quoteCommission: "0.02",
  })
  stats.update({
    side: "SELL",
    price: "11.2",
    quantity: "2",
    quoteQuantity: "22.4",
    interval: "1",
    quoteCommission: "0.02",
  })

  assert.equal(stats.value.volume.buy, "22.22")
  assert.equal(stats.value.volume.sell, "22.38")
  assert.equal(stats.value.profit, "0.16",
    "Realized PNL must use exchange fill quote notionals, not the submitted limit prices.")
})

test("classic grid stats expose valid zero-valued snapshots before the first fill", () => {
  const stats = new GridStats({ now: () => 12_000 })
  assert.deepEqual(stats.value, {
    runningTime: "0 secs",
    totalSpend: "0",
    executedOrders: {
      buy: 0,
      sell: 0,
    },
    volume: {
      buy: "0",
      sell: "0",
    },
    assetAmount: "0",
    averagePrice: "0",
    averageLevelProfit: "0",
    gridProfit: "0",
    profit: "0",
  })
})

test("Grid stats reject negative commissions, zero quote notional and excessive SELL fees", () => {
  const invalidUpdates = [
    {
      side: "BUY",
      baseCommission: "-0.01",
    },
    {
      side: "BUY",
      quoteCommission: "-0.01",
    },
    {
      side: "BUY",
      quoteQuantity: "0",
    },
    {
      side: "SELL",
      quoteQuantity: "1",
      quoteCommission: "1.01",
    },
  ]
  const stats = new GridStats({ now: () => 12_000 })
  for (const update of invalidUpdates) {
    assert.throws(
      () => stats.update({
        side: update.side,
        price: "10",
        quantity: "1",
        interval: "1",
        baseCommission: update.baseCommission ?? "0",
        quoteCommission: update.quoteCommission ?? "0",
        quoteQuantity: update.quoteQuantity,
      }),
      (error) => error instanceof GridCalculationError
        && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
    )
  }
})

test("Grid stats reject base commission that consumes the entire fill quantity", () => {
  const stats = new GridStats({ now: () => 12_000 })
  for (const side of ["BUY", "SELL"]) {
    assert.throws(
      () => stats.update({
        side,
        price: "10",
        quantity: "1",
        interval: "1",
        baseCommission: "1",
      }),
      (error) => error instanceof GridCalculationError
        && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
    )
  }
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
  assert.equal(stats.value.averagePrice, "9007199254740993.12",
    "Average price must retain the exact decimal value at its configured scale.")
})
