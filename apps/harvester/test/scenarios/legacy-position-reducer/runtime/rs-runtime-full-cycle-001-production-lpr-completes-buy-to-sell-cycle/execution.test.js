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

  assert.equal(
    result.output.status,
    "COMPLETED",
    `The production LPR graph must reach its terminal state; diagnostics: ${JSON.stringify(result.output.diagnostics)}`,
  )
  assert.equal(
    result.output.currentNodeId,
    "cycle-closed",
    "The production LPR graph must finish on the cycle-closed terminal node.",
  )
  const { evidence } = result.output.history.at(-1)
  assert.equal(
    evidence.businessState.lprTerminalReconciliationFactCount,
    1,
    "A fully filled LPR recovery SELL must append exactly one durable terminal reconciliation fact.",
  )
  assert.deepEqual(
    evidence.businessState.sellOrderOwnership,
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      purpose: "RECOVERY_SELL",
      positionIdPresent: true,
      cycleIdPresent: true,
    },
    "The recovery SELL must retain canonical LPR strategy, RECOVERY_SELL purpose, and durable Position/cycle ownership.",
  )
  assert.deepEqual(
    evidence.businessState.lprTerminalReconciliationFacts,
    [{
      terminalStatus: "FILLED",
      accountingApplied: true,
      eligible: true,
      appliedFillCount: 1,
    }],
    "The terminal LPR reconciliation fact must represent one eligible, accounted, fully filled SELL.",
  )
  assert.equal(
    evidence.businessState.buyOrderStatus,
    "FILLED",
    "The initial LPR BUY must be fully filled before the recovery SELL is completed.",
  )
  assert.equal(
    evidence.businessState.sellOrderStatus,
    "FILLED",
    "The LPR recovery SELL must reach a terminal FILLED state.",
  )
  assert.equal(
    evidence.businessState.sellOrderStrategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "The recovery SELL must be submitted by canonical Legacy Position Reducer ownership.",
  )
  assert.equal(
    evidence.businessState.brokerFillCount,
    2,
    "The simulated broker history must contain exactly the BUY and recovery SELL fills.",
  )
  assert.equal(
    evidence.businessState.portfolioAppliedFillCount,
    2,
    "The production Portfolio must apply both broker fills exactly once.",
  )
  assert.ok(
    evidence.assertions.length > 0 && evidence.assertions.every(({ passed }) => passed === true),
    `Every independent production LPR accounting/ownership assertion must pass: ${JSON.stringify(evidence.assertions)}`,
  )
})
