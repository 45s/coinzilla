import test from "node:test"
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createScenarioRunnerHost } from "../../../../src/infrastructure/http/create-scenario-runner-host.js"
import { createProcessScenarioAdapter } from "../../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "../../../../src/infrastructure/scenario-runner/cg-conservative-scenario-catalog.js"

function createTestSandboxLauncher() {
  // Test-only attestation exercises the host gate; it does not apply an OS sandbox.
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

function createHost() {
  const registration = getCgConservativeScenarioRegistration()
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
  return {
    registration,
    host: createScenarioRunnerHost({
      adapters: [adapter],
      strategyRegistrations: [registration],
    }),
  }
}

test("CON-SELL-001: DSR executes the profitable ADA recovery SELL through production functions", async () => {
  const { registration, host } = createHost()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-001")

  try {
    const catalogScenario = host.catalog[0].scenarios.find((item) => item.id === scenario.id)
    assert.equal(catalogScenario.executable, true,
      "The ADA scenario must be discoverable and executable from the DSR catalogue.")
    assert.deepEqual(catalogScenario.defaultInput, { caseId: "ada-real-recovery-profit" })
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: catalogScenario.defaultInput,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
    assert.equal(result.output.source, "production-application-and-domain-functions")
    assert.equal(result.output.output.sellPrice, "0.1532")
    assert.equal(result.output.output.realizedNetProfit, "0.05907064")
    assert.equal(result.output.output.residualDispositionReason, "MIN_NOTIONAL")
    assert.ok(result.output.trace.some((step) => step.source === "evaluateConservativeStrategy"),
      "The DSR worker must invoke the production Conservative strategy for SELL planning and residual classification.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.updateTradingAccounting"),
      "The DSR worker must apply canonical fills through production Portfolio/RecoveryLedger accounting.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"),
      "The DSR worker must complete through the production recovery-cycle workflow.")
    assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
      "The DSR worker must use the production completion recorder with a run-local simulation store.")
  } finally {
    await host.runner.close()
  }
})

test("CON-SELL-001: DSR preserves the historical ADA below-minProfit failure and valid MIN_NOTIONAL dust classification", async () => {
  const { registration, host } = createHost()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-001")

  try {
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: { caseId: "ada-historical-min-profit-dust" },
    })
    const result = await host.runner.waitForRun(accepted.runId)
    const output = result.output.output

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
    assert.equal(output.sellPrice, "0.1531")
    assert.equal(output.sellQuantity, "99.8")
    assert.equal(output.grossSellProceeds, "15.27938")
    assert.equal(output.sellCommission, "0.01527938")
    assert.equal(output.netSellProceeds, "15.26410062")
    assert.equal(output.realizedNetProfit, "0.04910062")
    assert.equal(output.requiredNetProceeds, "15.265")
    assert.equal(output.residualQuantity, "0.1")
    assert.equal(output.residualDispositionReason, "MIN_NOTIONAL")
    assert.equal(output.residualEvaluatedNotional, "0.01531")
    assert.equal(output.completionAccepted, false)
    assert.equal(output.completionReason, "RECOVERY_SELL_FAILED_MIN_PROFIT")
    assert.equal(output.brokerOrderId, "738736")
    assert.equal(output.profitShortfall, "0.00089938")
    assert.equal(output.activeAfterCompletion, "0.1")
    assert.equal(output.freeAfterCompletion, "0")
    assert.equal(output.completionFactCount, 0)
    assert.ok(result.output.trace.some((step) => step.source === "evaluateConservativeStrategy"),
      "Historical residual classification must come from the production Conservative evaluator.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"),
      "The historical below-minProfit result must be decided by the production completion workflow.")
  } finally {
    await host.runner.close()
  }
})
