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

function createHsrHost({ strategyRegistrations }) {
  const spawnSandboxedWorker = createNodeGuardedSimulationLauncher()
  const adapters = SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) =>
    createProcessScenarioAdapter({
      strategyId,
      spawnSandboxedWorker,
    }))
  return createScenarioRunnerHost({
    adapters,
    strategyRegistrations,
  })
}

function findHostScenario({ hostRegistration, scenarioId }) {
  return hostRegistration.scenarios.find((entry) => entry.id === scenarioId)
}

function getExecutableScenarios({ strategyRegistrations, catalog }) {
  const executableScenarios = []
  for (const registration of strategyRegistrations) {
    const hostRegistration = catalog.find((entry) =>
      entry.strategyId === registration.strategyId)
    assert.ok(hostRegistration,
      `HSR host must register canonical strategy ${registration.strategyId}.`)

    for (const scenario of registration.scenarios) {
      if (scenario.executable !== true ||
          scenario.executionStatus !== "EXECUTABLE") {
        continue
      }
      const hostScenario = findHostScenario({
        hostRegistration,
        scenarioId: scenario.id,
      })
      assert.ok(hostScenario,
        `HSR host catalog must contain canonical scenario ${registration.strategyId}/${scenario.id}.`)
      assert.equal(hostScenario.executable, true,
        `Canonical executable scenario ${registration.strategyId}/${scenario.id} must remain executable after HSR isolation and input-schema checks: ${hostScenario.readinessReasons.join("; ")}`)
      executableScenarios.push({
        registration,
        scenario,
      })
    }
  }
  return executableScenarios
}

function getBusinessContract({ scenario }) {
  return scenario.details ?? scenario
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function assertScenarioHasBusinessContract({ registration, scenario }) {
  const businessContract = getBusinessContract({ scenario })
  assert.ok(isRecord(businessContract.given),
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare its initial Given state.`)
  assert.ok(Array.isArray(businessContract.when) && businessContract.when.length > 0,
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare a non-empty ordered When event/action list.`)
  assert.ok(businessContract.when.every((step) =>
    isRecord(step) && typeof step.type === "string" && step.type.trim().length > 0),
  `Every When step must declare a business event/action type for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(isRecord(businessContract.then),
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare an explicit expected Then business state.`)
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
    `Production business scenario ${registration.strategyId}/${scenario.id} must complete: ${JSON.stringify(result)}`)
  assert.equal(result.output?.passed, true,
    `Production business behavior must satisfy its independent oracle for ${registration.strategyId}/${scenario.id}: ${JSON.stringify(result.output?.assertions)}`)
  assert.deepEqual(result.output?.expected, businessContract.then,
    `Production executor must use the canonical Then state as its independent business oracle for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(Array.isArray(result.output.assertions) && result.output.assertions.length > 0,
    `Business scenario ${registration.strategyId}/${scenario.id} must include independent named business assertions.`)
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true && typeof assertion.name === "string" && assertion.name.trim().length > 0),
  `Every independent business assertion must pass and have a name for ${registration.strategyId}/${scenario.id}.`)
}

test("HSR executes every canonical business scenario and verifies its expected outcome", async () => {
  const strategyRegistrations = getScenarioRunnerStrategyRegistrations()
  const host = createHsrHost({ strategyRegistrations })
  try {
    const scenarios = getExecutableScenarios({
      strategyRegistrations,
      catalog: host.catalog,
    })
    assert.ok(scenarios.length > 0,
      "HSR must discover executable business scenarios from the canonical strategy registrations.")

    for (const { registration, scenario } of scenarios) {
      const businessContract = assertScenarioHasBusinessContract({
        registration,
        scenario,
      })
      await executeBusinessScenario({
        host,
        registration,
        scenario,
        businessContract,
      })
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
