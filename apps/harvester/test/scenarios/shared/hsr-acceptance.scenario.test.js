import test from "node:test"
import assert from "node:assert/strict"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import {
  createNodeGuardedSimulationLauncher,
} from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import {
  createProcessScenarioAdapter,
} from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { SCENARIO_WORKER_ADAPTERS } from "./worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"

function createHsrHost() {
  const spawnSandboxedWorker = createNodeGuardedSimulationLauncher()
  const adapters = SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) =>
    createProcessScenarioAdapter({
      strategyId,
      spawnSandboxedWorker,
    }))
  return createScenarioRunnerHost({
    adapters,
    strategyRegistrations: getScenarioRunnerStrategyRegistrations(),
  })
}

function getExecutableScenarios({ catalog }) {
  return catalog.flatMap((registration) =>
    registration.scenarios
      .filter((scenario) => scenario.executable === true &&
        scenario.executionStatus === "EXECUTABLE")
      .map((scenario) => ({ registration, scenario })))
}

function getBusinessContract({ scenario }) {
  return scenario.details ?? scenario
}

function assertScenarioHasBusinessContract({ registration, scenario }) {
  const businessContract = getBusinessContract({ scenario })
  assert.ok(businessContract.then && typeof businessContract.then === "object" &&
    !Array.isArray(businessContract.then),
  `Executable business scenario ${registration.strategyId}/${scenario.id} must declare an explicit expected Then state.`)
  assert.ok(businessContract.given && typeof businessContract.given === "object" &&
    !Array.isArray(businessContract.given),
  `Executable business scenario ${registration.strategyId}/${scenario.id} must declare its initial Given state.`)
  assert.ok(businessContract.when && typeof businessContract.when === "object" &&
    !Array.isArray(businessContract.when),
  `Executable business scenario ${registration.strategyId}/${scenario.id} must declare the When event/action.`)
  return businessContract
}

async function executeBusinessScenario({ host, registration, scenario, businessContract }) {
  const accepted = host.runner.submit({
    strategyId: registration.strategyId,
    scenarioId: scenario.id,
    input: scenario.defaultInput ?? scenario.input ?? {},
  })
  assert.ok(["Accepted", "Starting", "Running", "Completed"].includes(accepted.status),
    `HSR must start business scenario ${registration.strategyId}/${scenario.id}: ${JSON.stringify(accepted)}`)

  const result = await host.runner.waitForRun(accepted.runId)
  assert.equal(result.status, "Completed",
    `Production Harvester must complete ${registration.strategyId}/${scenario.id}: ${JSON.stringify(result)}`)
  assert.equal(result.output?.passed, true,
    `Business invariants must pass for ${registration.strategyId}/${scenario.id}: ${JSON.stringify(result.output?.assertions)}`)
  assert.deepEqual(result.output?.output, businessContract.then,
    `Production business outcome must equal the canonical expected Then state for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(Array.isArray(result.output.assertions) && result.output.assertions.length > 0,
    `Business scenario ${registration.strategyId}/${scenario.id} must include independent named assertions.`)
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true && typeof assertion.name === "string" && assertion.name.trim().length > 0),
  `Every independent business assertion must pass and have a name for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(Array.isArray(result.output.trace) && result.output.trace.length > 0,
    `Production execution trace must be retained as diagnostic evidence for ${registration.strategyId}/${scenario.id}.`)
}

test("HSR verifies the expected business outcome of every canonical executable scenario", async () => {
  const host = createHsrHost()
  try {
    const scenarios = getExecutableScenarios({ catalog: host.catalog })
    assert.ok(scenarios.length > 0,
      "HSR must discover executable scenarios from the canonical strategy registrations.")

    for (const { registration, scenario } of scenarios) {
      const businessContract = assertScenarioHasBusinessContract({ registration, scenario })
      await executeBusinessScenario({ host, registration, scenario, businessContract })
    }

    const history = host.runner.listRuns()
    assert.equal(history.length, scenarios.length,
      "HSR must execute exactly one business run for every canonical executable scenario.")
    assert.ok(history.every((run) => run.status === "Completed" && run.output?.passed === true),
      "Every canonical business scenario must complete with passing independent business assertions.")
  } finally {
    await host.runner.close()
  }
})
