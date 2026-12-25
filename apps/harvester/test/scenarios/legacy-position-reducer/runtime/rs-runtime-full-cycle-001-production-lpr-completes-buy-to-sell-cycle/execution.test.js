import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-FULL-CYCLE-001 executes the complete production LPR BUY-to-SELL lifecycle through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    scenario,
  })

  assert.equal(result.output.status, "COMPLETED", JSON.stringify(result.output.diagnostics))
  assert.equal(result.output.currentNodeId, "cycle-closed")
  const evidence = result.output.history.at(-1).evidence
  assert.equal(evidence.businessState.lprTerminalReconciliationFactCount, 1)
  assert.deepEqual(evidence.businessState.sellOrderOwnership, {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_SELL",
    positionIdPresent: true,
    cycleIdPresent: true,
  })
  assert.deepEqual(evidence.businessState.lprTerminalReconciliationFacts, [{
    terminalStatus: "FILLED",
    accountingApplied: true,
    eligible: true,
    appliedFillCount: 1,
  }])
  assert.equal(evidence.businessState.buyOrderStatus, "FILLED")
  assert.equal(evidence.businessState.sellOrderStatus, "FILLED")
  assert.equal(evidence.businessState.sellOrderStrategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(evidence.businessState.brokerFillCount, 2)
  assert.equal(evidence.businessState.portfolioAppliedFillCount, 2)
  assert.ok(
    evidence.assertions.length > 0 && evidence.assertions.every(({ passed }) => passed === true),
    JSON.stringify(evidence.assertions),
  )
})
