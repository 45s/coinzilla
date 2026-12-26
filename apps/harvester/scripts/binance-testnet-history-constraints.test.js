import assert from "node:assert/strict"
import test from "node:test"

import {
  isValidBinanceHistoryLimit,
  MAX_BINANCE_HISTORY_LIMIT,
} from "./binance-testnet-history-constraints.js"

test("defines and enforces the shared Binance history endpoint limit", () => {
  assert.equal(MAX_BINANCE_HISTORY_LIMIT, 1000, "the shared history ceiling must match the Binance Spot endpoint contract")
  assert.equal(isValidBinanceHistoryLimit(1), true, "the minimum positive history limit must be accepted")
  assert.equal(isValidBinanceHistoryLimit(MAX_BINANCE_HISTORY_LIMIT), true, "the endpoint maximum history limit must be accepted")
  assert.equal(isValidBinanceHistoryLimit(0), false, "zero history limits must be rejected")
  assert.equal(isValidBinanceHistoryLimit(MAX_BINANCE_HISTORY_LIMIT + 1), false, "history limits above the endpoint maximum must be rejected")
  assert.equal(isValidBinanceHistoryLimit(1.5), false, "fractional history limits must be rejected")
  assert.equal(isValidBinanceHistoryLimit("10"), false, "string history limits must be rejected rather than coerced")
  assert.equal(isValidBinanceHistoryLimit(Number.POSITIVE_INFINITY), false, "non-finite history limits must be rejected")
})
