import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "./grid-settings.js"

test("classic grid constructs Farmzilla-compatible levels and per-level position size", () => {
  const settings = createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
    settingsId: "fixture-settings",
  })
  assert.equal(settings.interval,
  1,
  "grid interval is range divided by configured level count")
  assert.equal(settings.positionSize,
  1.5,
  "Farmzilla rounds position size to significant digits")
  assert.deepEqual(Array.from(settings.levelsInfo.keys()),
  [10,
  11,
  12,
  13],
    "grid levels start at minimum and stop one interval below maximum")
  assert.deepEqual(settings.levelsInfo.get(10),
  { orders: [],
  buyPrice: -1,
  sellPrice: 11 },
    "the lowest level has no lower BUY level and pairs with the next SELL level")
  assert.deepEqual(settings.levelsInfo.get(13),
  { orders: [],
  buyPrice: 12,
  sellPrice: 14 },
    "the highest configured level pairs with the configured maximum price")
})

test("classic grid rejects invalid range and non-positive level count", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: 14,
    maxRangePrice: 10,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
  }),
  /below maxRangePrice/,
  "minimum range must be lower than maximum range")
  assert.throws(() => createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 0,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
  }),
  /positive integer/,
  "grid level count must be positive")
})


test("classic grid preserves Farmzilla significant-digit precision", () => {
  const settings = createGridSettings({
    minRangePrice: 0.406,
    maxRangePrice: 0.41,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
  })
  assert.deepEqual(Array.from(settings.levelsInfo.keys()),
  [0.406,
  0.407,
  0.408,
  0.409])
  assert.equal(settings.interval,
  0.001)
  assert.equal(settings.positionSize,
  Number((20 / 0.409).toPrecision(2)))
})


test("classic grid rejects zero significant-digit precision", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 0,
  }),
  /sizePrecision must be an integer from 1 to 100/)
})


test("classic grid rejects price precision that collapses configured levels", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: 1,
    maxRangePrice: 1.0001,
    levels: 100,
    amount: 100,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 1,
    sizePrecision: 2,
  }),
  /collapses multiple grid levels/)
})

test("classic grid requires a positive market price range", () => {
  assert.throws(() => createGridSettings({
    minRangePrice: 0,
    maxRangePrice: 1,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
  }),
  /greater than zero/)
})


test("classic grid creates a unique settings identity when one is not supplied", () => {
  const input = {
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.1,
    precision: 4,
    sizePrecision: 2,
  }
  const first = createGridSettings(input)
  const second = createGridSettings(input)
  assert.match(first.settingsId,
  /^[0-9a-f-]{36}$/i)
  assert.notEqual(first.settingsId,
  second.settingsId)
})
