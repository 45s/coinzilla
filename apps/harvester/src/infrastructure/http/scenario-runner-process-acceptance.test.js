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


test("executes every Conservative recovery-dust subcase through the local Harvester API on Windows", { skip: process.platform !== "win32" }, async () => {
  const eventBus = new EventBus()
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      HARVESTER_API_PORT: "0",
      COINZILLA_SOURCE_REVISION: "e".repeat(40),
    },
    logger: { info() {} },
  })
  const apiBase = `http://127.0.0.1:${service.address.port}/api/v1/scenario-runner`
  const caseIdsByScenario = {
    "CON-RECOVERY-002": ["zro-quantity-step", "positive-sub-step"],
    "CON-RECOVERY-003": ["minimum-quantity", "minimum-notional"],
    "CON-RECOVERY-004": ["sellable-residual", "zero-notional", "non-terminal-sell", "below-minimum-profit", "price-filter-blocked"],
  }

  try {
    const catalogResponse = await fetch(`${apiBase}/catalog`)
    assert.equal(catalogResponse.status, 200,
      "The local Harvester API must expose the Conservative scenario catalogue on Windows.")
    const catalogEnvelope = await catalogResponse.json()
    const registration = catalogEnvelope.data.find((strategy) => strategy.strategyId === "CG-conservative")
    assert.ok(registration,
      "The Dashboard API must publish the Conservative scenario registration.")
    const scenarios = registration.scenarios.filter((scenario) => scenario.executable === true)
    assert.equal(scenarios.length, 3,
      "The three recovery-dust application scenarios must be executable through the local Windows runner.")

    const completedRuns = []
    for (const scenario of scenarios) {
      for (const caseId of caseIdsByScenario[scenario.id]) {
        const result = await executeScenarioThroughApi({
          apiBase,
          scenario,
          strategyId: "CG-conservative",
          input: { caseId },
        })
        assertScenarioRunSucceeded({ scenario, result })
        assert.equal(result.output.source, "production-application-workflow",
          `Conservative scenario ${scenario.id}/${caseId} must report production application-workflow execution.`)
        assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
          `Conservative scenario ${scenario.id}/${caseId} must expose the production recovery completion recorder in its trace.`)
        completedRuns.push(result)
      }
    }

    assert.equal(completedRuns.length, 9,
      "The local Dashboard runner must execute all nine recovery-dust subcases, not only each catalogue parent.")
    const historyResponse = await fetch(`${apiBase}/runs`)
    assert.equal(historyResponse.status, 200,
      "The Dashboard history endpoint must expose completed Conservative scenario runs.")
    const historyEnvelope = await historyResponse.json()
    assert.equal(historyEnvelope.data.length, completedRuns.length,
      "Every Conservative dust subcase must appear in local Scenario Runner history.")
    assert.deepEqual(
      historyEnvelope.data.map((run) => run.runId).sort(),
      completedRuns.map((run) => run.runId).sort(),
      "Local run history must preserve the exact identities of all nine completed dust subcases.",
    )
  } finally {
    await service.close()
    await eventBus.close()
  }
})
