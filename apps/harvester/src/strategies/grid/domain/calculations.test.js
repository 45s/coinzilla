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
  fees: {
    makerRate: "0",
    takerRate: "0",
    reservedRate: "0",
  },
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
  price: "12.2223",
  quantity: "1.8" },
  "the replacement SELL covers quote spend after commission reduces sellable base quantity")
})

test("classic grid adds SELL base commission to replacement BUY quantity", () => {
  assert.deepEqual(calculateGridReplacementOrder({
    executedOrder: { side: "SELL",
    price: "12",
    quantity: "2",
    commission: "0.02" },
    settings: createSettings(),
  }),
  { side: "BUY",
  price: "11",
  quantity: "2.02" },
  "the replacement BUY must restore the base quantity debited by the SELL and its base-asset commission")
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


test("classic grid rejects SELL commissions exceeding gross quote proceeds before replacement", () => {
  const invalidSellCommissions = [
    {
      quoteQuantity: "12",
      quoteCommission: "12.01",
      commission: "0",
    },
    {
      quoteQuantity: "1",
      quoteCommission: "0.2",
      commission: "0.9",
    },
  ]
  for (const commissionEvidence of invalidSellCommissions) {
    assert.throws(
      () => calculateGridReplacementOrder({
        executedOrder: {
          side: "SELL",
          price: "12",
          quantity: "1",
          ...commissionEvidence,
        },
        settings: createSettings(),
      }),
      (error) => error instanceof GridCalculationError
        && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
    )
  }
})

test("classic grid rejects a fill whose commission consumes the full base quantity", () => {
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "BUY",
    price: "11",
    quantity: "1",
    commission: "1" },
    settings: createSettings(),
  }),
  /Base commission must be smaller than executed base quantity/)
  assert.throws(() => calculateGridReplacementOrder({
    executedOrder: { side: "SELL",
    price: "12",
    quantity: "1",
    commission: "1" },
    settings: createSettings(),
  }),
  /Base commission must be smaller than executed base quantity/)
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
  quantity: "2.01" })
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
    price: "1371.74",
    quantity: "1.8",
  }, "the commission-adjusted break-even price must use the market's decimal price precision")
})


test("classic grid raises paired SELL above break-even for configured maker and taker fees", () => {
  const settings = {
    ...createSettings(),
    fees: {
      makerRate: "0.001",
      takerRate: "0.001",
      reservedRate: "0.001",
    },
    levelsInfo: new Map([
      ["11", {
        buyPrice: "10",
        sellPrice: "11.01",
      }],
    ]),
  }
  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: "BUY",
      price: "11",
      quantity: "2",
      commission: "0",
      quoteCommission: "0",
      orderId: "grid-buy-fee-test",
    },
    settings,
  })

  assert.deepEqual(replacement, {
    side: "SELL",
    price: "11.0775",
    quantity: "1.99",
  }, "the configured BUY and SELL fee reserves must both be covered, with at least one price tick of net profit")
})

test("classic grid uses the larger configured maker or taker fee rate", () => {
  const settings = {
    ...createSettings(),
    fees: {
      makerRate: "0.0005",
      takerRate: "0.002",
      reservedRate: "0.002",
    },
    levelsInfo: new Map([
      ["11", {
        buyPrice: "10",
        sellPrice: "11.01",
      }],
    ]),
  }
  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: "BUY",
      price: "11",
      quantity: "2",
      commission: "0",
      orderId: "grid-buy-taker-fee-test",
    },
    settings,
  })

  assert.deepEqual(replacement, {
    side: "SELL",
    price: "11.0997",
    quantity: "1.99",
  })
})


test("rejects invalid fee reserves before calculating a Grid replacement SELL", () => {
  assert.throws(
    () => calculateGridReplacementOrder({
      executedOrder: {
        side: "BUY",
        price: "11",
        quantity: "2",
        commission: "0",
      },
      settings: {
        ...createSettings(),
        fees: {
          makerRate: "1",
          takerRate: "0.001",
          reservedRate: "1",
        },
      },
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
  )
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


test("logs BUY commission evidence at DEBUG without promoting it to WARN", () => {
  const debugRecords = []
  const warningRecords = []
  calculateGridReplacementOrder({
    executedOrder: {
      side: "BUY",
      price: "11",
      quantity: "2",
      commission: "0.2",
      orderId: "buy-commission-1",
      symbol: "TESTUSDT",
    },
    settings: createSettings(),
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
  })

  assert.equal(debugRecords.length, 1)
  assert.equal(debugRecords[0].message, "GRID_ORDER_TRACE fill.buy_commission_evidence")
  assert.equal(debugRecords[0].orderId, "buy-commission-1")
  assert.equal(debugRecords[0].commission, "0.2")
  assert.equal(typeof debugRecords[0].REASON, "string")
  assert.equal(Object.hasOwn(debugRecords[0], "executedOrder"), false)
  assert.equal(warningRecords.length, 0)
})
