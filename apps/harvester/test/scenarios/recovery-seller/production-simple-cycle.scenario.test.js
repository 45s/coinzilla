import assert from "node:assert/strict"
import test from "node:test"
import { executeRecoverySellerRunnerScenario, getRecoverySellerRunnerCatalog } from "./runner-adapter.js"
import { recoverySellerSimpleCycleScenario } from "./registry/index.js"

test("RS-005-016 remains blocked until the independent production DSR proof is complete", async () => {
  const catalogEntry = getRecoverySellerRunnerCatalog().find(({ id }) => id === recoverySellerSimpleCycleScenario.id)
  assert.equal(catalogEntry.id, recoverySellerSimpleCycleScenario.id)\n  assert.equal(catalogEntry.name, recoverySellerSimpleCycleScenario.name)
  assert.equal(catalogEntry.executable, false)
  assert.equal(catalogEntry.executionStatus, "BLOCKED")
  assert.ok(catalogEntry.readinessReasons.length >= 3)

  await assert.rejects(
    executeRecoverySellerRunnerScenario({
      runId: "run-rs-production-simple-cycle",
      scenarioId: recoverySellerSimpleCycleScenario.id,
      input: recoverySellerSimpleCycleScenario.given.input,
    }),
    /BLOCKED/,
  )
})
