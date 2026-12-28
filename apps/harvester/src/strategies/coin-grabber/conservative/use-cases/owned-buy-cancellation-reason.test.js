import assert from "node:assert/strict"
import test from "node:test"
import { getBuyCancellationReasonPrefix } from "./owned-buy-cancellation-reason.js"

test("maps each cancellation trigger to its stable reason prefix", () => {
  const cases = [
    ["PROCESS_SHUTDOWN", "SHUTDOWN"],
    ["STRATEGY_SAFETY_PAUSE", "STRATEGY_SAFETY_PAUSE"],
    ["HIGH_VOLATILITY_PROTECTION", "VOLATILITY_PROTECTION"],
    ["OPERATOR_BUY_PAUSE", "OPERATOR_BUY_PAUSE"],
    ["AGGRESSIVE_STOP", "AGGRESSIVE_STOP"],
    ["UNRECOGNIZED_REASON", "ACCOUNT_INTEGRITY_HALT"],
  ]
  for (const [reason, expected] of cases) {
    assert.equal(getBuyCancellationReasonPrefix({ reason }), expected, `Cancellation reason ${reason} must retain its stable prefix.`)
  }
})
