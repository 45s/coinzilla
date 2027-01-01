import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "./settings.js"
import { addDecimal, compareDecimal, multiplyDecimal } from "@coinzilla/utils"
import {
  GRID_SETTINGS_ERROR_CODES,
  GridSettingsError,
} from "./settings-error.js"

test("classic grid constructs Farmzilla-compatible levels and exchange-precision-sized orders", () => {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
    settingsId: "fixture-settings",
  })
  assert.equal(settings.interval,
  "1",
  "grid interval is range divided by configured level count")
  assert.equal(settings.levelsInfo.get("13").positionSize,
  "1.53",
  "the initial order quantity is rounded to the market quantity precision")
  assert.deepEqual(Array.from(settings.levelsInfo.keys()),
  ["10",
  "11",
  "12",
  "13"],
    "grid levels start at minimum and stop one interval below maximum")
  assert.deepEqual(settings.levelsInfo.get("10"),
  { orders: [],
  buyPrice: "-1",
  sellPrice: "11",
  positionSize: "2" },
    "the lowest level has no lower BUY level and pairs with the next SELL level")
  assert.deepEqual(settings.levelsInfo.get("13"),
  { orders: [],
  buyPrice: "12",
  sellPrice: "14",
  positionSize: "1.53" },
    "the highest configured level pairs with the configured maximum price")
})


test("reserves the larger configured maker/taker fee in every Grid BUY size", () => {
  const base = {
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "52.03",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }
  const unreserved = createGridSettings({
    ...base,
    fees: {
      makerRate: "0",
      takerRate: "0",
    },
  })
  const settings = createGridSettings({
    ...base,
    fees: {
      makerRate: "0.0005",
      takerRate: "0.001",
    },
  })

  assert.deepEqual(settings.fees, {
    makerRate: "0.0005",
    takerRate: "0.001",
    reservedRate: "0.001",
  })
  assert.equal(unreserved.levelsInfo.get("13").positionSize, "1")
  assert.equal(settings.levelsInfo.get("13").positionSize, "0.99",
    "BUY quantity must reserve the worst-case configured commission before rounding to market precision.")
})

test("allocates the total investment limit equally across levels and reserves fees within that budget", () => {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "BUDGETUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
    fees: {
      makerRate: "0.001",
      takerRate: "0.002",
    },
  })
  const perLevelBudget = "20"
  let totalReservedQuote = "0"
  for (const [price, level] of settings.levelsInfo) {
    const grossQuote = multiplyDecimal({
      left: price,
      right: level.positionSize,
    })
    const reservedQuote = multiplyDecimal({
      left: grossQuote,
      right: "1.002",
    })
    assert.ok(compareDecimal({
      left: reservedQuote,
      right: perLevelBudget,
    }) <= 0,
      `Each level BUY plus its worst-case fee reserve must fit within investmentLimit / levels; level=${price}`)
    totalReservedQuote = addDecimal({
      left: totalReservedQuote,
      right: reservedQuote,
    })
  }
  assert.ok(compareDecimal({
    left: totalReservedQuote,
    right: "80",
  }) <= 0,
    "All initial BUY levels and their fee reserves together must never exceed the full Grid investmentLimit.")
})

test("rejects malformed or out-of-range Grid fee configuration", () => {
  const base = {
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }

  assert.throws(
    () => createGridSettings({
      ...base,
      fees: {
        makerRate: "0.001",
        takerRate: "not-a-rate",
      },
    }),
    (error) => error instanceof GridSettingsError
      && error.code === GRID_SETTINGS_ERROR_CODES.INVALID_FEES,
  )
  assert.throws(
    () => createGridSettings({
      ...base,
      fees: {
        makerRate: "1",
        takerRate: "0.001",
      },
    }),
    (error) => error instanceof GridSettingsError
      && error.code === GRID_SETTINGS_ERROR_CODES.INVALID_FEES,
  )
})

test("classic grid rejects invalid range and non-positive level count", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: "14",
    maxRangePrice: "10",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }),
  /below maxRangePrice/,
  "minimum range must be lower than maximum range")
  assert.throws(() => createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 0,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }),
  /positive integer/,
  "grid level count must be positive")
})


test("classic grid preserves Farmzilla price precision and uses exchange quantity decimal precision", () => {
  const settings = createGridSettings({
    minRangePrice: "0.406",
    maxRangePrice: "0.41",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  })
  assert.deepEqual(Array.from(settings.levelsInfo.keys()),
  ["0.406",
  "0.407",
  "0.408",
  "0.409"])
  assert.equal(settings.interval,
  "0.001")
  assert.equal(settings.levelsInfo.get("0.409").positionSize,
  "48.89")
})


test("classic grid rejects invalid exchange quantity precision", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: -1,
  }),
  /quantityPrecision must be an integer from 0 to 100/)
})



test("classic grid supports markets whose exchange quantity precision is zero", () => {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 0,
  })
  assert.equal(settings.quantityPrecision, 0)
  assert.equal(settings.levelsInfo.get("13").positionSize, "1")
})

test("classic grid rejects price precision that collapses configured levels", () => {
  assert.throws(
    () => createGridSettings({
      minRangePrice: "1",
      maxRangePrice: "1.0001",
      levels: 100,
      investmentLimit: "100",
      symbol: "TESTUSDT",
      pricePrecision: 1,
      quantityPrecision: 2,
    }),
    (error) => error instanceof GridSettingsError
      && error.code === GRID_SETTINGS_ERROR_CODES.INVALID_INTERVAL,
  )
})

test("classic grid requires a positive market price range", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: "0",
    maxRangePrice: "1",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }),
  /greater than zero/)
})


test("classic grid creates a unique settings identity when one is not supplied", () => {
  const input = {
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }
  const first = createGridSettings(input)
  const second = createGridSettings(input)
  assert.match(first.settingsId,
  /^[0-9a-f-]{36}$/i)
  assert.notEqual(first.settingsId,
  second.settingsId)
})


test("classic grid rejects non-finite numeric settings and invalid market metadata", () => {
  const valid = {
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }
  assert.throws(
    () => createGridSettings({
      ...valid,
      investmentLimit: "not-a-decimal",
    }),
    /investmentLimit must be a valid decimal string/,
  )
  assert.throws(
    () => createGridSettings({
      ...valid,
      symbol: "  ",
    }),
    /symbol must be a non-empty string/,
  )
  assert.throws(
    () => createGridSettings({
      ...valid,
      settingsId: "  ",
    }),
    /settingsId must be a non-empty string/,
  )
})

test("classic grid rejects invalid upper bounds, investmentLimit, and price precision", () => {
  const valid = {
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    pricePrecision: 4,
    quantityPrecision: 2,
  }
  assert.throws(
    () => createGridSettings({
      ...valid,
      maxRangePrice: "0",
    }),
    /range prices must be greater than zero/,
  )
  assert.throws(
    () => createGridSettings({
      ...valid,
      investmentLimit: "0",
    }),
    /investmentLimit must be greater than zero/,
  )
  assert.throws(
    () => createGridSettings({
      ...valid,
      pricePrecision: 101,
    }),
    /pricePrecision must be an integer from 0 to 100/,
  )
  assert.throws(
    () => createGridSettings({
      ...valid,
      quantityPrecision: 101,
    }),
    /quantityPrecision must be an integer from 0 to 100/,
  )
})

test("classic grid rejects a position size that rounds to zero at exchange precision", () => {
  assert.throws(
    () => createGridSettings({
      minRangePrice: "1000",
      maxRangePrice: "2000",
      levels: 1,
      investmentLimit: "0.001",
      symbol: "TESTUSDT",
      pricePrecision: 5,
      quantityPrecision: 0,
    }),
    /investmentLimit \/ levels cannot fund a positive order/,
  )
})

test("rounds Grid prices by token-derived decimal places rather than significant digits", () => {
  const settings = createGridSettings({
    minRangePrice: "1234.56",
    maxRangePrice: "1234.76",
    levels: 2,
    investmentLimit: "100",
    symbol: "TESTUSDT",
    pricePrecision: 2,
    quantityPrecision: 2,
  })
  assert.deepEqual(Array.from(settings.levelsInfo.keys()), ["1234.56", "1234.66"])
  assert.equal(settings.interval, "0.1")
})

test("returns typed Grid-owned failures for invalid market precision", () => {
  assert.throws(
    () => createGridSettings({
      minRangePrice: "10",
      maxRangePrice: "14",
      levels: 4,
      investmentLimit: "80",
      symbol: "TESTUSDT",
      pricePrecision: -1,
      quantityPrecision: 2,
    }),
    (error) => error instanceof GridSettingsError
      && error.code === GRID_SETTINGS_ERROR_CODES.INVALID_PRICE_PRECISION,
  )
})

test("keeps Grid range, interval, level keys and per-order sizing as exact decimal strings", () => {
  const settings = createGridSettings({
    minRangePrice: "9007199254740993.123456789",
    maxRangePrice: "9007199254740993.123456791",
    levels: 2,
    investmentLimit: "100",
    symbol: "EXACTUSDT",
    pricePrecision: 9,
    quantityPrecision: 18,
    settingsId: "exact-decimal-settings",
  })
  assert.equal(settings.interval, "0.000000001")
  assert.equal(typeof settings.levelsInfo.get("9007199254740993.123456789").positionSize, "string")
  assert.deepEqual(Array.from(settings.levelsInfo.keys()), [
    "9007199254740993.123456789",
    "9007199254740993.12345679",
  ])
})
