import { validateScenarioInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { GRID_SCENARIO_EXECUTORS } from "./executors/registry.js"
import { gridScenarioRegistry } from "./registry/index.js"

const STRATEGY_ID = "grid"

export async function executeGridScenario({
  runId,
  scenarioId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const definition = gridScenarioRegistry.find((item) => item.id === scenarioId)
  if (!definition) {
    throw new Error(`Grid scenario "${scenarioId}" is not supported by the canonical scenario registry`)
  }
  if (definition.executable !== true || !definition.execution?.executorId) {
    throw new Error(`Grid scenario "${scenarioId}" is not executable in the current isolated adapter`)
  }
  const effectiveInput = {
    ...(definition.input ?? {}),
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
    executorRegistry: GRID_SCENARIO_EXECUTORS,
    runId,
    input: effectiveInput,
    context: { strategyId: STRATEGY_ID },
    signal,
  })
  return result.output
}
