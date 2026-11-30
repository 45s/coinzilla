import assert from "node:assert/strict"
import test from "node:test"
import { executeAdaRecoveryProfitScenario } from "./ada-recovery-scenario.js"

test("CON-SELL-001: production ADA recovery accepts valid MIN_NOTIONAL dust after meeting minProfit", async () => {
  const result = await executeAdaRecoveryProfitScenario({
    runId: "ada-recovery-profitable",
    scenarioId: "CON-SELL-001",
  })
  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.completionAccepted, true)
  assert.equal(result.output.completionReason, null)
  assert.equal(result.output.residualDispositionReason, "MIN_NOTIONAL")
  assert.equal(result.output.freeQuantity, "0.1")
  assert.equal(result.output.completionFactCount, 1)
  assert.ok(result.trace.some((step) => step.source === "evaluateConservativeStrategy"))
  assert.ok(result.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"))
})

test("CON-SELL-001: historical ADA recovery remains incomplete below minProfit despite valid MIN_NOTIONAL dust", async () => {
  const result = await executeAdaRecoveryProfitScenario({
    runId: "ada-recovery-below-min-profit",
    scenarioId: "CON-SELL-001",
    caseId: "ada-historical-min-profit-dust",
  })
  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.completionAccepted, false)
  assert.equal(result.output.completionReason, "RECOVERY_SELL_FAILED_MIN_PROFIT")
  assert.equal(result.output.pause, true)
  assert.equal(result.output.freeQuantity, "0")
  assert.equal(result.output.completionFactCount, 0)
  assert.ok(result.trace.some((step) => step.source === "recordRecoveryCycleCompleted"))
})
