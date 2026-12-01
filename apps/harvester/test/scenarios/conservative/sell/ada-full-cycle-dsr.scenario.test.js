import test from "node:test"
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createScenarioRunnerHost } from "../../../../src/infrastructure/http/create-scenario-runner-host.js"
import { createProcessScenarioAdapter } from "../../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "../registry/dsr-catalog.js"

function createTestSandboxLauncher() {
  // Test-only attestation exercises the DSR host gate; it does not apply an OS sandbox.
  const launcher = ({ workerPath, env, execArgv, stdio }) => fork(workerPath, [], {
    env,
    execArgv,
    stdio,
  })
  launcher.isolationAttestation = {
    level: "os",
    networkAccess: "deny",
    filesystemAccess: "read-only-allowlisted-runtime",
    processExecution: "deny-child-processes",
    memoryLimitBytes: 268_435_456,
    cpuTimeLimitMs: 30_000,
    wallTimeLimitMs: 30_000,
    maxOutputBytes: 1_048_576,
    bwrapSha256: "a".repeat(64),
    prlimitSha256: "b".repeat(64),
    shellSha256: "c".repeat(64),
    nodeRuntimeSha256: "d".repeat(64),
    cgroupV2Verified: true,
  }
  return launcher
}

test("CON-SELL-002: DSR executes the full ADA recovery cycle through production Harvester composition and fresh durable-state projection", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-002")
  assert.ok(scenario, "The ADA full-cycle scenario must be in the canonical Conservative registry")
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })

  try {
    const catalogScenario = host.catalog[0].scenarios.find((item) => item.id === scenario.id)
    assert.equal(catalogScenario.executable, true,
      "The canonical ADA full-cycle scenario must be launchable from DSR")
    assert.deepEqual(catalogScenario.defaultInput, {})
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: catalogScenario.defaultInput,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
    assert.equal(result.output.source, "production-harvester-composition-and-operational-state-projection")
    assert.equal(result.output.output.buySubmissionCount, 1)
    assert.equal(result.output.output.sellSubmissionCount, 1)
    assert.equal(result.output.output.durableFillFactCount, 2)
    assert.equal(result.output.output.durableCompletionFactCount, 1)
    assert.equal(result.output.output.projectedCompletedCycleCountFromFreshProjection, 1)
    assert.equal(result.output.output.activeQuantityAfterCompletion, "0")
    assert.equal(result.output.output.freeQuantityAfterCompletion, "0.1")
    assert.equal(result.output.output.productionCompletionFactInventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST")
    assert.equal(result.output.output.productionCompletionFactInventoryDisposition.reason, "MIN_NOTIONAL")
    assert.equal(result.output.output.productionCompletionFactInventoryDisposition.quantity, "0.1")
    assert.ok(Number(result.output.output.independentlyCalculatedNetProfit) >= 0.05,
      "The independent fill oracle must meet the configured minProfit")
    assert.ok(result.output.trace.some((step) => step.source === "createHarvesterTradingEngine.processMarketPrice"),
      "The scenario must invoke production market evaluation and order submission")
    assert.ok(result.output.trace.some((step) => step.source === "createUserDataEventHandler.processOrderUpdate"),
      "The scenario must deliver fills through the production user-data event workflow")
    assert.ok(result.output.trace.some((step) => step.source === "createUserDataEventHandler.finalizeUserDataEvent"),
      "The production bootstrap handler must perform the post-fill strategy re-evaluation")
    assert.ok(result.output.trace.some((step) => step.source === "recordExecutionFill"),
      "The scenario must durably record canonical execution fills")
    assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
      "The scenario must persist production recovery-cycle completion")
    assert.ok(result.output.trace.some((step) => step.source === "projectHarvesterOperationalState"),
      "The scenario must reconstruct completion evidence from durable facts after execution")
  } finally {
    await host.runner.close()
  }
})
