import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { recoverySellerScenarioRegistry } from "./registry/index.js"
import { RECOVERY_SELLER_SCENARIO_EXECUTORS } from "./executors/registry.js"

export function getRecoverySellerRunnerCatalog() {
  return Object.freeze(recoverySellerScenarioRegistry.map((definition) => Object.freeze({
    ...definition,
    executionStatus: definition.executable === true ? "EXECUTABLE" : "BLOCKED",
    executable: definition.executable === true,
    readinessReasons: definition.readinessReasons ?? (
      definition.executable === true
        ? Object.freeze([])
        : Object.freeze(["No verified production-flow executor and isolation proof is registered for this scenario."])
    ),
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
  if (!definition) {
    throw new Error(`RS scenario "${scenarioId}" is not supported by the canonical scenario registry.`)
  }
  if (definition.executable !== true || !definition.execution?.executorId) {
    const reason = definition.readinessReasons?.join("; ") || "The canonical definition is not marked executable."
    throw new Error(`RS scenario "${scenarioId}" is BLOCKED: ${reason}`)
  }
  const effectiveInput = {
    ...(definition.defaultInput ?? definition.input ?? {}),
    ...(input ?? {}),
  }
  if (definition.inputSchema) {
    const validation = validateInput({
      schema: definition.inputSchema,
      input: effectiveInput,
    })
    if (!validation.valid) {\n      throw new TypeError(validation.errors.join("; "))\n    }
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
