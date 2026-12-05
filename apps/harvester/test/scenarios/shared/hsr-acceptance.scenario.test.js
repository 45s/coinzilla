import test from "node:test"
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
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

function getExecutableScenarios({ strategyRegistrations }) {
  const executableScenarios = []
  for (const registration of strategyRegistrations) {
    for (const scenario of registration.scenarios) {
      if (scenario.executable === true &&
          scenario.executionStatus === "EXECUTABLE") {
        executableScenarios.push({
          registration,
          scenario,
        })
      }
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

function matchesExpectedBusinessState({ actual, expected }) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return false
    }
    for (let index = 0; index < expected.length; index += 1) {
      if (!matchesExpectedBusinessState({
        actual: actual[index],
        expected: expected[index],
      })) {
        return false
      }
    }
    return true
  }
  if (isRecord(expected)) {
    return isRecord(actual) &&
      Object.entries(expected).every(([key, expectedValue]) =>
        Object.hasOwn(actual, key) &&
        matchesExpectedBusinessState({
          actual: actual[key],
          expected: expectedValue,
        }))
  }
  return isDeepStrictEqual(actual, expected)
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
  const businessExpectationKeys = Object.keys(businessContract.then)
    .filter((key) => !["scenarioId", "productionAssertionsPass", "passed"].includes(key))
  assert.ok(businessExpectationKeys.length > 0,
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare business facts in Then, not only runner metadata.`)
  return businessContract
}

async function executeBusinessScenario({ host, registration, scenario, businessContract }) {
  const accepted = host.runner.submit({
    strategyId: registration.strategyId,
    scenarioId: scenario.id,
    input: scenario.defaultInput ?? scenario.input ?? {},
  })
  const result = await host.runner.waitForRun(accepted.runId)
  assert.equal(result.output?.passed, true,
    `Production business behavior must satisfy its independent oracle for ${registration.strategyId}/${scenario.id}: ${JSON.stringify(result.output?.assertions)}`)
  const hasExplicitThen = businessContract.expectedState === undefined ||
    businessContract.then !== businessContract.expectedState
  if (hasExplicitThen && Object.hasOwn(result.output, "expected")) {
    assert.deepEqual(result.output.expected, businessContract.then,
      `Production executor must use the canonical Then state as its independent business oracle for ${registration.strategyId}/${scenario.id}.`)
  } else if (hasExplicitThen) {
    assert.equal(matchesExpectedBusinessState({
      actual: result.output.output,
      expected: businessContract.then,
    }), true,
    `Production business output must satisfy the canonical Then facts for ${registration.strategyId}/${scenario.id}. Expected: ${JSON.stringify(businessContract.then)}. Actual: ${JSON.stringify(result.output.output)}.`)
  }
  assert.ok(Array.isArray(result.output.assertions) && result.output.assertions.length > 0,
    `Business scenario ${registration.strategyId}/${scenario.id} must include independent named business assertions.`)
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true &&
    typeof assertion.name === "string" &&
    assertion.name.trim().length > 0 &&
    Object.hasOwn(assertion, "actual") &&
    Object.hasOwn(assertion, "expected")),
  `Every independent business assertion must pass and have a name for ${registration.strategyId}/${scenario.id}.`)
}

test("HSR executes every canonical business scenario and verifies its expected outcome", async () => {
  const strategyRegistrations = getScenarioRunnerStrategyRegistrations()
  const host = createHsrHost({ strategyRegistrations })
  try {
    const scenarios = getExecutableScenarios({
      strategyRegistrations,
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

  } finally {
    await host.runner.close()
  }
})
