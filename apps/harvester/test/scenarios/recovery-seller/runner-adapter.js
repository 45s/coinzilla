import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { recoverySellerScenarioRegistry } from "./registry/index.js"
import { RECOVERY_SELLER_SCENARIO_EXECUTORS } from "./executors/registry.js"

export function getRecoverySellerRunnerCatalog() {
  return Object.freeze(recoverySellerScenarioRegistry.map((definition) => {
    const executable = definition.executable !== false &&
      definition.status !== "BLOCKED" &&
      Boolean(definition.execution?.executorId)
    const readinessReasons = definition.readinessReasons ?? (
      executable
        ? Object.freeze([])
        : Object.freeze(["No verified production-flow executor and isolation proof is registered for this scenario."])
    )
    return Object.freeze({
      ...definition,
      executionStatus: executable ? "EXECUTABLE" : "BLOCKED",
      executable,
      readinessReasons,
    })
  }))
}

function findScenarioDefinition({ scenarioId }) {
  const definition = recoverySellerScenarioRegistry.find((scenario) => scenario.id === scenarioId)
  if (!definition) {
    throw new Error(`RS scenario "${scenarioId}" is not supported by the canonical scenario registry.`)
  }
  return definition
}

function assertScenarioExecutable({ definition, scenarioId }) {
  if (definition.executable === false || definition.status === "BLOCKED" || !definition.execution?.executorId) {
    const reason = definition.readinessReasons?.join("; ") || "The canonical definition is not marked executable."
    throw new Error(`RS scenario "${scenarioId}" is BLOCKED: ${reason}`)
  }
}

function resolveScenarioInput({ definition, input }) {
  const effectiveInput = {
    ...(definition.defaultInput ?? definition.input ?? {}),
    ...(input ?? {}),
  }
  if (definition.inputSchema) {
    const validation = validateInput({
      schema: definition.inputSchema,
      input: effectiveInput,
    })
    if (!validation.valid) {
      throw new TypeError(validation.errors.join("; "))
    }
  }
  return effectiveInput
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
  const definition = findScenarioDefinition({
    scenarioId,
  })
  assertScenarioExecutable({
    definition,
    scenarioId,
  })
  const effectiveInput = resolveScenarioInput({
    definition,
    input,
  })
  const result = await executeScenario({
    definition,
    executorRegistry: RECOVERY_SELLER_SCENARIO_EXECUTORS,
    runId,
    input: effectiveInput,
    context: {
      strategyId: "RS",
    },
    signal,
  })
  return result.output
}
