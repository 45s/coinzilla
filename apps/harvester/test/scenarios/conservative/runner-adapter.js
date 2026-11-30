import { validateScenarioInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeConservativeScenario as executeApplicationScenario } from "../../../src/application/scenarios/conservative/scenario-executor.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

const STRATEGY_ID = "CG-conservative"

/**
 * Generic DSR adapter. Scenario definitions, case data, financial oracles and
 * execution logic are owned by the application scenario registry. This adapter
 * only resolves public catalogue metadata, validates input, and delegates.
 */
export async function executeConservativeScenario({
  runId,
  scenarioId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const registration = getCgConservativeScenarioRegistration()
  if (registration.strategyId !== STRATEGY_ID) {
    throw new Error(`Unexpected Conservative scenario strategy "${registration.strategyId}"`)
  }
  const scenario = registration.scenarios.find((item) => item.id === scenarioId)
  if (!scenario || scenario.executable !== true || !scenario.inputSchema) {
    throw new Error(`Conservative scenario "${scenarioId}" is not executable in the current isolated adapter`)
  }
  const effectiveInput = {
    ...scenario.input,
    ...(input ?? {}),
  }
  const validation = validateScenarioInput({
    schema: scenario.inputSchema,
    input: effectiveInput,
  })
  if (!validation.valid) {
    throw new TypeError(validation.errors.join("; "))
  }
  const caseId = validation.value?.caseId ?? effectiveInput.caseId
  return executeApplicationScenario({
    runId,
    scenario,
    caseId,
    signal,
  })
}
