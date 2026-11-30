import test from "node:test"
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"
import { createProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import { getRecoverySellerRunnerCatalog } from "../scenario-runner/rs-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "../scenario-runner/cg-conservative-scenario-catalog.js"

function createTestSandboxLauncher() {
  // Test-only attestation exercises the host gate; it does not apply an OS sandbox.
  // The test worker remains inside the adapter's allowlisted worker directory.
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

test("host executes the registered production RS runtime scenario in a child process with simulation-only ports", async () => {
  const registeredScenario = getRecoverySellerRunnerCatalog().find((item) =>
    item.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  const scenario = {
    ...registeredScenario,
    status: "IMPLEMENTED",
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: [],
  }
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
  const updates = []
  assert.equal(adapter.osSandboxVerified, true,
    "The test launcher attestation must satisfy the process adapter profile for this host-to-worker plumbing test.")
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    scenarioCatalog: [scenario],
    eventBus: {
      publish: (event) => updates.push(event),
    },
  })

  try {
    assert.equal(host.catalog[0].scenarios[0].executable, true,
      JSON.stringify(host.catalog[0].scenarios[0]))
    const accepted = host.runner.submit({
      strategyId: "RS",
      scenarioId: scenario.id,
      input: scenario.input,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.source, "production-runtime-evaluator")
    assert.equal(result.output.scenarioId, "RS-RUNTIME-SELL-SUBMISSION-001")
    assert.equal(result.output.passed, true)
    assert.equal(result.replayProvenance.verified, false,
      "The test-only launcher must not fabricate trusted build provenance.")
    assert.ok(result.replayProvenance.missing.includes("verified build artifact provenance is unavailable"),
      "The run must report that immutable build-artifact provenance is not available.")
    const blockedReplay = host.runner.replay(accepted.runId)
    assert.equal(blockedReplay.status, "Blocked",
      "Matching source revision alone must not enable exact replay.")
    assert.match(blockedReplay.diagnostics[0], /verified build artifact provenance/)
    assert.equal(result.output.output.decision.outcome, "SUBMIT")
    assert.equal(result.output.output.submitted, true)
    assert.ok(result.output.trace.some((step) => step.source === "createRecoverySellerRuntimeDispatch"))
    assert.ok(result.output.trace.some((step) => step.kind === "simulated-broker"))

    const statuses = updates
      .filter((event) => event.data.runId === accepted.runId)
      .map((event) => event.data.status)
    assert.ok(statuses.indexOf("Running") > statuses.indexOf("Starting"))
    assert.equal(statuses.at(-1), "Completed")
  } finally {
    await host.runner.close()
  }
})


test("host executes a Conservative recovery-dust application scenario through the isolated worker", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-RECOVERY-002")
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
      "The Conservative recovery-dust scenario must be executable through its registered isolated application adapter.")
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: catalogScenario.defaultInput,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.passed, true,
      "The production Portfolio workflow must complete the valid dust recovery cycle.")
    assert.equal(result.output.source, "production-application-workflow",
      "The Dashboard result must identify the real application workflow as its execution source.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.updateTradingAccounting"),
      "The trace must show canonical fills applied through the production accounting use case.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"),
      "The trace must show the production recovery-cycle completion workflow.")
    assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
      "The trace must show the production durable completion recorder behind a run-local store port.")
  } finally {
    await host.runner.close()
  }
})

test("host executes the ADA recovery SELL scenario through DSR and production Conservative/accounting functions", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-001")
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
      "The ADA scenario must be discoverable and executable from the DSR catalogue.")
    assert.deepEqual(catalogScenario.defaultInput, {
      caseId: "ada-real-recovery-profit",
    })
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

test("DSR replays the exact historical ADA below-minProfit completion failure and accepts MIN_NOTIONAL dust", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-001")
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })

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
    assert.equal(output.completionAccepted, false)\n    assert.equal(output.completionReason, "RECOVERY_SELL_FAILED_MIN_PROFIT")\n    assert.equal(output.brokerOrderId, "738736")\n    assert.equal(output.profitShortfall, "0.00089938")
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

test("host executes the Conservative filter lifecycle through the production worker adapter", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-FILTER-002")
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
      "The isolated CG adapter and declared input schema must make the filter lifecycle scenario executable.")
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: scenario.input,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.source, "production-domain-functions")
    assert.equal(result.output.scenarioId, "CON-FILTER-002")
    assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
    assert.ok(result.output.trace.some((step) => step.source === "evaluateConservativeStrategy"),
      "The isolated worker must execute the same Conservative decision function used by trading.")
    assert.ok(result.output.trace.some((step) => step.source === "createMarketMetadataCache"),
      "The isolated worker must execute the same exchange-filter cache used by trading.")
    assert.ok(result.output.trace.some((step) => step.source === "classifySubmissionFailure"),
      "The isolated worker must use the production broker-rejection classifier.")
    assert.ok(result.output.trace.some((step) => step.source === "refreshFiltersAfterDefiniteBrokerRejection"),
      "The isolated worker must use the production rejection-triggered filter refresh handler.")
  } finally {
    await host.runner.close()
  }
})
