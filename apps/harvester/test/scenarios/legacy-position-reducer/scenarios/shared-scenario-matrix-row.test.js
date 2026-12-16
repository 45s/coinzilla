import assert from "node:assert/strict"
import test from "node:test"
import { scenario as sharedAccountReservationScenario } from "../shared-account-quote-reservation/rs-008-019-aggregate-quote-commitments-defer-another-buy/scenario.js"
import { scenario as sharedMarketVolatilityScenario } from "../shared-market-volatility/rs-008-024-lpr-only-market-uses-shared-volatility-gate/scenario.js"

test("shared account reservation scenarios preserve their explicit issue matrix row", () => {
  assert.ok(
    sharedAccountReservationScenario.authority.includes("issue-1780: RS-008-018-C"),
    "The shared-account scenario factory must preserve the supplied matrixRowId instead of silently falling back to its subcase ID",
  )
})

test("shared market volatility scenarios preserve their explicit issue matrix row", () => {
  assert.ok(
    sharedMarketVolatilityScenario.authority.includes("issue-1780: RS-008-017-A"),
    "The shared-market volatility factory must preserve the supplied matrixRowId instead of silently falling back to its subcase ID",
  )
})
