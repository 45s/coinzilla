import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../shared/hsr.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { aggressiveSubmissionOwnershipScenario as scenario } from "./scenario.js"

test("GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001 executes the production shared ownership validator through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    scenario,
  })

  assert.equal(result.output?.passed, true,
    `Aggressive ownership must satisfy the shared production contract: ${JSON.stringify(result.output?.assertions)}`)
  assert.equal(result.output.businessState.gridBuyOwnershipValid, true)
  assert.equal(result.output.businessState.gridSellOwnershipValid, true)
  assert.equal(result.output.businessState.gridSellInventoryLotPreserved, true)
  assert.equal(result.output.businessState.aggressiveRejectsLprCycleIdentity, true)
  assert.equal(result.output.businessState.lprCannotClaimAggressiveGridSell, true)
  assert.equal(result.output.businessState.missingInventoryLotRejected, true)
  assert.equal(result.output.businessState.brokerSubmissionCallCount, 0)
  assert.match(result.output.businessState.lprCycleRejectionReason, /^REASON: /)
  assert.match(result.output.businessState.crossStrategyRejectionReason, /^REASON: /)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
