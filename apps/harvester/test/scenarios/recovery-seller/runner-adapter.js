import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario } from "../shared/execution-contract.js"
import { RECOVERY_SELLER_SCENARIO_EXECUTORS } from "./executors/registry.js"

function hasRegisteredExecutor({ definition, executorRegistry }) {
  const executorId = definition.execution?.executorId
  return typeof executorId === "string" &&
    typeof executorRegistry?.resolve === "function" &&
    typeof executorRegistry.resolve(executorId) === "function"
}

function getDefinitionExecutionStatus({ definition, executorAvailable }) {
  if (definition.executionStatus === "PRELIMINARY") {
    return "PRELIMINARY"
  }
  if (definition.executable === true &&
      definition.executionStatus === "EXECUTABLE" &&
      definition.status !== "BLOCKED" &&
      definition.execution?.executorId &&
      executorAvailable) {
    return "EXECUTABLE"
  }
  return "BLOCKED"
}

function getReadinessReasons({ definition, executionStatus, executorAvailable }) {
  if (definition.executable === true && !executorAvailable) {
    return Object.freeze([
      `No registered executor binding is available for "${definition.execution?.executorId ?? "missing"}".`,
    ])
  }
  if (definition.readinessReasons !== undefined) {
    return definition.readinessReasons
  }
  if (executionStatus === "PRELIMINARY") {
    return Object.freeze([
      "This helper-only definition does not execute the full Recovery Seller lifecycle.",
    ])
  }
  if (executionStatus === "EXECUTABLE") {
    return Object.freeze([])
  }
  return Object.freeze([
    "No verified production-flow executor and isolation proof is registered for this scenario.",
  ])
}

export function getRecoverySellerRunnerCatalog({
  scenarioDefinitions = [],
  executorRegistry = RECOVERY_SELLER_SCENARIO_EXECUTORS,
} = {}) {
  return Object.freeze(scenarioDefinitions.map((definition) => {
    const executorAvailable = hasRegisteredExecutor({
      definition,
      executorRegistry,
    })
    const executionStatus = getDefinitionExecutionStatus({
      definition,
      executorAvailable,
    })
    return Object.freeze({
      ...definition,
      executionStatus,
      executable: executionStatus === "EXECUTABLE",
      readinessReasons: getReadinessReasons({
        definition,
        executionStatus,
        executorAvailable,
      }),
    })
  }))
}

async function findScenarioDefinition({ scenarioId }) {
  const { recoverySellerScenarioRegistry } = await import("./registry/index.js")
  const definition = recoverySellerScenarioRegistry.find((scenario) => scenario.id === scenarioId)
  if (!definition) {
    throw new Error(`RS scenario "${scenarioId}" is not supported by the canonical scenario registry.`)
  }
  const catalogEntry = getRecoverySellerRunnerCatalog({
    scenarioDefinitions: recoverySellerScenarioRegistry,
  }).find((scenario) => scenario.id === scenarioId)
  if (!catalogEntry) {
    throw new Error(`RS scenario "${scenarioId}" has no executable catalog entry.`)
  }
  return { definition, catalogEntry }
}

function assertScenarioExecutable({ definition, scenarioId }) {
  const executorAvailable = hasRegisteredExecutor({
    definition,
    executorRegistry: RECOVERY_SELLER_SCENARIO_EXECUTORS,
  })
  const executionStatus = getDefinitionExecutionStatus({
    definition,
    executorAvailable,
  })
  if (executionStatus !== "EXECUTABLE") {
    const reason = getReadinessReasons({
      definition,
      executionStatus,
      executorAvailable,
    }).join("; ") || "The canonical definition is not marked executable."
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
  definition: suppliedDefinition,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const definition = suppliedDefinition ?? await findScenarioDefinition({
    scenarioId,
  })
  if (definition.id !== scenarioId) {
    throw new Error(`RS scenario definition identity mismatch: expected "${scenarioId}", received "${definition.id}".`)
  }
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
