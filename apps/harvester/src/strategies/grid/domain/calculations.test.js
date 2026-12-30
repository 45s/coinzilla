import test from "node:test"
import assert from "node:assert/strict"
import { calculateGridReplacementOrder,
findGridBuyPriceLevels } from "./calculations.js"
import {
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "./calculation-error.js"

function createSettings() {
  return { pricePrecision: 4,
  quantityPrecision: 2,
  levelsInfo: new Map([
    ["10",
    { buyPrice: "-1",
    sellPrice: "11" }],
    ["11",
    { buyPrice: "10",
    sellPrice: "12" }],
    ["12",
    { buyPrice: "11",
    sellPrice: "13" }],
    ["13",
    { buyPrice: "12",
    sellPrice: "14" }],
  ]) }
}

test("classic grid selects BUY levels strictly below current price, highest first", () => {
  assert.deepEqual(findGridBuyPriceLevels({ currentPrice: "12",
  levelsInfo: createSettings().levelsInfo }),
  ["11",
  "10"],
    "the current level is excluded and lower levels are returned in descending order")
})

test("classic grid maps BUY fill to the paired SELL price", () => {
  assert.deepEqual(calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "2",
    commission: "0" },
    settings: createSettings(),
  }),
  { side: "SELL",
  price: "12",
  quantity: "2" },
  "a BUY fill places its paired SELL at the configured sell level")
})

test("classic grid maps SELL fill to the paired BUY price", () => {
  assert.deepEqual(calculateGridReplacementOrder({
    executedOrder: { side: "SELL",
    price: "12",
    quantity: "2",
    commission: "0" },
    settings: createSettings(),
  }),
  { side: "BUY",
  price: "11",
  quantity: "2" },
  "a SELL fill places its paired BUY at the configured buy level")
})

test("classic grid deducts BUY base commission and raises SELL to break-even", () => {
  assert.deepEqual(calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "2",
    commission: "0.2" },
    settings: createSettings(),
  }),
  { side: "SELL",
  price: "12.2222",
  quantity: "1.8" },
  "the replacement SELL covers quote spend after commission reduces sellable base quantity")
})

test("classic grid deducts SELL commission from replacement BUY quantity only", () => {
  assert.deepEqual(calculateGridReplacementOrder({
    executedOrder: { side: "SELL",
    price: "12",
    quantity: "2",
    commission: "0.02" },
    settings: createSettings(),
  }),
  { side: "BUY",
  price: "11",
  quantity: "1.98" },
  "Farmzilla retains the configured prior BUY price after SELL commission")
})

test("classic grid rejects execution prices absent from configured levels", () => {
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "99",
    quantity: "1",
    commission: "0" },
    settings: createSettings(),
  }),
  /not a configured grid level/,
  "an unknown execution price must not create a replacement order")
})


test("classic grid rejects a fill whose commission consumes the full base quantity", () => {
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "1",
    commission: "1" },
    settings: createSettings(),
  }),
  /quantity after commission must be greater than zero/)
})


test("classic grid rejects invalid executed quantities and commissions", () => {
  const settings = createSettings()
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "0",
    commission: "0" },
    settings,
  }),
  /quantity must be greater than zero/)
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "1",
    commission: "-0.1" },
    settings,
  }),
  /commission must be non-negative/)
})


test("SELL fill creates a BUY at the paired previous level", () => {
  const settings = createSettings()
  const replacement = calculateGridReplacementOrder({
    executedOrder: { side: "SELL",
    price: "11",
    quantity: "2",
    commission: "0.01",
    orderId: "sell-1" },
    settings,
  })
  assert.deepEqual(replacement,
  { side: "BUY",
  price: "10",
  quantity: "1.99" })
})

test("returns an upper-boundary SELL fill to the highest configured BUY level", () => {
  const settings = createSettings()

  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: "SELL",
      price: "14",
      quantity: "1",
      commission: "0",
    },
    settings,
  })

  assert.deepEqual(
    [replacement.side, replacement.price],
    ["BUY", "13"],
    "The upper-boundary SELL must pair back to the last actual grid level.")
})

test("uses token-derived price precision for commission break-even replacement orders", () => {
  const settings = {
    ...createSettings(),
    pricePrecision: 2,
    levelsInfo: new Map([
      ["1234.56", {
        buyPrice: "-1",
        sellPrice: "1234.66",
      }],
    ]),
  }
  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: "BUY",
      price: "1234.56",
      quantity: "2",
      commission: "0.2",
    },
    settings,
  })

  assert.deepEqual(replacement, {
    side: "SELL",
    price: "1371.73",
    quantity: "1.8",
  }, "the commission-adjusted break-even price must use the market's decimal price precision")
})

test("returns typed Grid-owned failures for invalid execution side", () => {
  assert.throws(
    () => calculateGridReplacementOrder({
      executedOrder: {
        side: "HOLD",
        price: "11",
        quantity: "1",
        commission: "0",
      },
      settings: createSettings(),
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
  )
})
