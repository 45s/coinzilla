import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { recoverySellerScenarioRegistry } from "./registry/index.js"
import { RECOVERY_SELLER_SCENARIO_EXECUTORS } from "./executors/registry.js"

const DEFAULT_BLOCK_REASON = "No canonical Recovery Seller production-flow executor is registered for this scenario."

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value
  }
  for (const child of Object.values(value)) {
    deepFreeze(child)
  }
  return Object.freeze(value)
}

export function getRecoverySellerRunnerCatalog() {
  return deepFreeze(recoverySellerScenarioRegistry.map((definition) => ({
    ...definition,
    executionStatus: definition.executionStatus ??
      (definition.executable === true ? "EXECUTABLE" : "BLOCKED"),
    executable: definition.executable === true,
    readinessReasons: definition.readinessReasons ??
      (definition.executable === true ? [] : [DEFAULT_BLOCK_REASON]),
  })))
}

export async function executeRecoverySellerRunnerScenario({
  runId,
  scenarioId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const definition = recoverySellerScenarioRegistry.find((scenario) => scenario.id === scenarioId)
  if (!definition || !definition.execution?.executorId) {
    throw new Error(`RS scenario "${scenarioId}" is not supported by the canonical scenario registry or has no executor.`)
  }
  const effectiveInput = {
    ...(definition.input ?? {}),
    ...(input ?? {}),
  }
  const validation = definition.inputSchema
    ? validateInput({
      schema: definition.inputSchema,
      input: effectiveInput,
    })
    : {
      valid: true,
      errors: [],
    }
  if (!validation.valid) {
    throw new TypeError(validation.errors.join("; "))
  }
  const result = await executeScenario({
    definition,
    executorRegistry: RECOVERY_SELLER_SCENARIO_EXECUTORS,
    runId,
    input: effectiveInput,
    context: { strategyId: "RS" },
    signal,
  })
  return result.output
}
