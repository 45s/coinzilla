import assert from "node:assert/strict"
import test from "node:test"
import {
  executeRecoverySellerRunnerScenario,
  getRecoverySellerRunnerCatalog,
} from "./runner-adapter.js"
import { recoverySellerSimpleCycleScenario } from "./registry/index.js"

test("RS-005-016 executes the full production cycle through user-data event reconciliation", async () => {
  const scenario = recoverySellerSimpleCycleScenario
  const catalogEntry = getRecoverySellerRunnerCatalog().find(({ id }) =>
    id === scenario.id)
  assert.equal(catalogEntry.executable, true)
  assert.equal(catalogEntry.executionStatus, "EXECUTABLE")
  assert.deepEqual(catalogEntry.readinessReasons, [])

  const result = await executeRecoverySellerRunnerScenario({
    runId: "run-rs-production-simple-cycle",
    scenarioId: scenario.id,
    input: scenario.input,
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.deepEqual(result.output, scenario.then)
  assert.ok(result.trace.some((step) =>
    step.source === "makeOrderEventWorkflow.processUserDataEventTransition"))
  assert.ok(result.trace.some((step) =>
    step.source === "createRecoverySellerAccountingWorkflow.reconcileTerminalMixedSell"))
  assert.ok(result.assertions.some((assertion) =>
    assertion.name === "BUY Fill append precedes Portfolio publication" &&
    assertion.passed))
  assert.ok(result.assertions.some((assertion) =>
    assertion.name === "mixed-SELL append precedes both accounting projection commits" &&
    assertion.passed))
})
