import assert from "node:assert/strict"
import test from "node:test"

import {
  isValidBinanceSpotSymbol,
  normalizeBinanceSpotSymbol,
} from "./binance-market-symbol.js"

test("accepts only uppercase ASCII Binance Spot symbols within the supported length", () => {
  assert.equal(isValidBinanceSpotSymbol("A1234"), true, "the five-character minimum symbol must be accepted")
  assert.equal(isValidBinanceSpotSymbol("A".repeat(20)), true, "the twenty-character maximum symbol must be accepted")
  assert.equal(isValidBinanceSpotSymbol("a1234"), false, "lowercase symbols must be rejected by strict API boundaries")
  assert.equal(isValidBinanceSpotSymbol("A123"), false, "symbols shorter than five characters must be rejected")
  assert.equal(isValidBinanceSpotSymbol("A".repeat(21)), false, "symbols longer than twenty characters must be rejected")
  assert.equal(isValidBinanceSpotSymbol("ABC-USD"), false, "symbols containing punctuation must be rejected")
  assert.equal(isValidBinanceSpotSymbol(12345), false, "non-string symbol values must be rejected")
})

test("normalizes operator input without changing the strict shared symbol predicate", () => {
  assert.equal(normalizeBinanceSpotSymbol(" zrousdt "), "ZROUSDT", "operator input must trim whitespace and normalize case")
  assert.throws(
    () => normalizeBinanceSpotSymbol(null),
    /symbol must be a string/,
    "operator symbol normalization must reject non-string input",
  )
  assert.throws(
    () => normalizeBinanceSpotSymbol("ABC-USD"),
    /5–20 ASCII letters or digits/,
    "operator symbol normalization must reject unsupported symbol characters",
  )
})
