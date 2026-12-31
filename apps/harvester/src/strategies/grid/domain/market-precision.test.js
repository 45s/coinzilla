import assert from "node:assert/strict"
import test from "node:test"
import {
  addMultiplyToMarketPrecision,
  divideByProductToMarketPrecision,
  multiplyDivideToMarketPrecision,
  subtractDivideToMarketPrecision,
  roundToMarketPrecision,
  subtractToMarketPrecision,
} from "./market-precision.js"

test("rounds decimal market values without binary floating-point tie errors", () => {
  assert.equal(roundToMarketPrecision({
    value: "1.005",
    precision: 2,
  }), "1.01", "half-up rounding must preserve the expected two-decimal market value")
})

test("divides by exact products before rounding quantity precision", () => {
  assert.equal(divideByProductToMarketPrecision({
    dividend: "80",
    firstDivisor: "4",
    secondDivisor: "13",
    precision: 2,
  }), "1.54", "initial Grid quantity must be rounded once after exact division")
})

test("subtracts commissions using exact decimal arithmetic", () => {
  assert.equal(subtractToMarketPrecision({
    minuend: "2",
    subtrahend: "0.02",
    precision: 2,
  }), "1.98", "commission must be deducted at the exchange quantity precision")
})

test("calculates break-even prices without intermediate floating-point multiplication", () => {
  assert.equal(multiplyDivideToMarketPrecision({
    multiplicand: "1234.56",
    multiplier: "2",
    divisor: "1.8",
    precision: 2,
  }), "1371.73", "break-even price must use token-derived decimal price precision")
})

test("derives Grid intervals and levels with exact decimal arithmetic", () => {
  const interval = subtractDivideToMarketPrecision({
    minuend: "0.41",
    subtrahend: "0.406",
    divisor: "4",
    precision: 3,
  })
  assert.equal(interval, "0.001", "the interval must be rounded to market price precision")
  assert.equal(addMultiplyToMarketPrecision({
    base: "0.406",
    increment: interval,
    multiplier: "3",
    precision: 3,
  }), "0.409", "each level must be derived from the exact base and interval")
})

test("rejects non-finite inputs and unsupported decimal precision", () => {
  assert.throws(() => roundToMarketPrecision({
    value: Number.NaN,
    precision: 2,
  }), /value must be a decimal string/)
  assert.throws(() => roundToMarketPrecision({
    value: "1.23",
    precision: 101,
  }), /scale must be an integer from 0 to 100/)
})

test("preserves large exact decimal values as strings at market precision", () => {
  assert.equal(roundToMarketPrecision({
    value: "9007199254740993.123456789",
    precision: 9,
  }), "9007199254740993.123456789")
})
