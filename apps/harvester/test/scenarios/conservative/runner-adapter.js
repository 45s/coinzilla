import { validateScenarioInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { CONSERVATIVE_SCENARIO_EXECUTORS } from "./executors/registry.js"
import { conservativeScenarioRegistry } from "./registry/index.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

const STRATEGY_ID = "CG-conservative"

export async function executeConservativeScenario({
  runId,
  scenarioId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const definition = conservativeScenarioRegistry.find((item) => item.id === scenarioId)
  if (!definition) {
    throw new Error(`Conservative scenario "${scenarioId}" is not supported by the canonical scenario registry`)
  }
  if (definition.executable !== true || !definition.execution?.executorId) {
    throw new Error(`Conservative scenario "${scenarioId}" is not executable in the current isolated adapter`)
  }
  const registration = getCgConservativeScenarioRegistration()
  if (registration.strategyId !== STRATEGY_ID) {
    throw new Error(`Unexpected Conservative scenario strategy "${registration.strategyId}"`)
  }
  const scenario = registration.scenarios.find((item) => item.id === scenarioId)
  if (!scenario?.executable || !scenario.inputSchema) {
    throw new Error(`Conservative scenario "${scenarioId}" has no validated executable input contract`)
  }
  const effectiveInput = {
    ...definition.input,
    ...(input ?? {}),
  }
  const validation = validateScenarioInput({
    schema: definition.inputSchema,
    input: effectiveInput,
  })
  if (!validation.valid) {
    throw new TypeError(validation.errors.join("; "))
  }
  const result = await executeScenario({
    definition,
    executorRegistry: CONSERVATIVE_SCENARIO_EXECUTORS,
    runId,
    input: effectiveInput,
    context: { strategyId: STRATEGY_ID },
    signal,
  })
  return result.output
}

export function getConservativeRunnerCatalog() {
  return getCgConservativeScenarioRegistration().scenarios
}
