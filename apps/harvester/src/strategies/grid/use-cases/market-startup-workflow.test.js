import test from "node:test"
import assert from "node:assert/strict"
import {
  isMarketReady,
  isPositiveDecimalPrice,
} from "./market-startup-workflow.js"

test("validates positive decimal market prices", () => {
  assert.equal(isPositiveDecimalPrice("10.5"), true)
  assert.equal(isPositiveDecimalPrice("0"), false)
  assert.equal(isPositiveDecimalPrice("not-a-price"), false)
})

test("delegates readiness to the Grid strategy readiness port", () => {
  const context = {
    settings: { symbol: "BTCUSDT" },
    isTradingReady: ({ symbol }) => symbol === "BTCUSDT",
  }
  assert.equal(isMarketReady(context), true)
})
