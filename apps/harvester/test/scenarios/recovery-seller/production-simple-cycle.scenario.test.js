import assert from "node:assert/strict"
import test from "node:test"
import { executeRecoverySellerRunnerScenario } from "./runner-adapter.js"
import { recoverySellerSimpleCycleScenario } from "./registry/index.js"

test("RS-005-016: DSR discovers and executes the production BUY, mixed SELL, and next BUY cycle offline", async () => {
  const execution = await executeRecoverySellerRunnerScenario({
    runId: "run-rs-production-simple-cycle",
    scenarioId: recoverySellerSimpleCycleScenario.id,
    input: recoverySellerSimpleCycleScenario.input,
  })
  assert.deepEqual(execution, recoverySellerSimpleCycleScenario.then)
})
