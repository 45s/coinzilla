import assert from "node:assert/strict"
import nodeTest from "node:test"

import { isShutdownRecoveryInputUnavailable } from "./shutdown-recovery-sell-coverage.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-recovery-sell-coverage.test.js] ${name}`, ...testArgs)
}

test("classifies unavailable recovery inputs without misclassifying exchange-filter rejection", () => {
  for (const reason of [
    "MARKET_PRICE_UNAVAILABLE",
    "STALE_MARKET_PRICE",
    "MARKET_METADATA_UNAVAILABLE",
    "KEEP_QUANTITY_UNAVAILABLE",
    "RECOVERY_SELL_PLAN_UNAVAILABLE",
    "MARKET_METADATA_LOOKUP_FAILED",
    "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
  ]) {
    assert.equal(
      isShutdownRecoveryInputUnavailable({ assessment: { reason } }),
      true,
      `The ${reason} state must block recovery evaluation`,
    )
  }
  assert.equal(
    isShutdownRecoveryInputUnavailable({
      assessment: { reason: "SELL_EXCHANGE_FILTER_REJECTED" },
    }),
    false,
    "A strategy exchange-filter decision is distinct from unavailable recovery inputs",
  )
})
