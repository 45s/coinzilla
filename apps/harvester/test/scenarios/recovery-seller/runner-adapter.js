import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { executeScenario, executeScenarioGraph } from "../shared/execution-contract.js"
import {
  defineScenario,
  isCanonicalScenarioDefinition,
} from "../shared/define-scenario.js"
import { LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS } from "./executors/registry.js"

function hasRegisteredExecutor({ definition, executorRegistry }) {
  const executorId = definition.execution?.executorId
  if (typeof executorId !== "string" ||
      typeof executorRegistry?.resolve !== "function" ||
      typeof executorRegistry.resolve(executorId) !== "function") {
    return false
  }
  if (!definition.graph) {
    return true
  }
  const hasProductionRuntime = typeof executorRegistry.resolveHarvesterOptions === "function" &&
    typeof executorRegistry.resolveHarvesterOptions(executorId) === "function"
  const hasEventInjector = typeof executorRegistry.resolveGraphEventHandler === "function" &&
    typeof executorRegistry.resolveGraphEventHandler(executorId) === "function"
  const hasEvidenceCapture = typeof executorRegistry.resolveGraphEvidenceHandler === "function" &&
    typeof executorRegistry.resolveGraphEvidenceHandler(executorId) === "function"
  const requiresGuardEvaluator = definition.graph.transitions.some((transition) =>
    transition.guard !== undefined)
  const hasGuardEvaluator = !requiresGuardEvaluator ||
    (typeof executorRegistry.resolveGraphGuardEvaluator === "function" &&
      typeof executorRegistry.resolveGraphGuardEvaluator(executorId) === "function")
  return hasProductionRuntime && hasEventInjector && hasEvidenceCapture && hasGuardEvaluator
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
      "This helper-only definition does not execute the full Legacy Position Reducer lifecycle.",
    ])
  }
  if (executionStatus === "EXECUTABLE") {
    return Object.freeze([])
  }
  return Object.freeze([
    "No verified production-flow executor and isolation proof is registered for this scenario.",
  ])
}

export function getLegacyPositionReducerRunnerCatalog({
  scenarioDefinitions = [],
  executorRegistry = LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS,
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
    const catalogEntry = {
      ...definition,
      executionStatus,
      executable: executionStatus === "EXECUTABLE",
      readinessReasons: getReadinessReasons({
        definition,
        executionStatus,
        executorAvailable,
      }),
    }
    Object.defineProperty(catalogEntry, "canonicalDefinition", {
      value: definition,
    })
    return Object.freeze(catalogEntry)
  }))
}

async function findScenarioDefinition({ scenarioId }) {
  const { legacyPositionReducerScenarioRegistry } = await import("./registry/index.js")
  const definition = legacyPositionReducerScenarioRegistry.find((scenario) => scenario.id === scenarioId)
  if (!definition) {
    throw new Error(`LPR scenario "${scenarioId}" is not supported by the canonical scenario registry.`)
  }
  const catalogEntry = getLegacyPositionReducerRunnerCatalog({
    scenarioDefinitions: legacyPositionReducerScenarioRegistry,
  }).find((scenario) => scenario.id === scenarioId)
  if (!catalogEntry) {
    throw new Error(`LPR scenario "${scenarioId}" has no executable catalog entry.`)
  }
  return {
    definition,
    catalogEntry,
  }
}

function assertScenarioExecutable({ definition, scenarioId }) {
  const executorAvailable = hasRegisteredExecutor({
    definition,
    executorRegistry: LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS,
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
    throw new Error(`LPR scenario "${scenarioId}" is BLOCKED: ${reason}`)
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

async function resolveRunnerScenario({
  scenarioId,
  suppliedDefinition,
  suppliedCatalogEntry,
}) {
  const resolvedScenario = suppliedDefinition && suppliedCatalogEntry
    ? {
      definition: suppliedDefinition,
      catalogEntry: suppliedCatalogEntry,
    }
    : await findScenarioDefinition({ scenarioId })
  const { definition: receivedDefinition, catalogEntry } = resolvedScenario
  const definition = isCanonicalScenarioDefinition(receivedDefinition)
    ? receivedDefinition
    : defineScenario(receivedDefinition)
  if (definition.id !== scenarioId || catalogEntry.id !== scenarioId) {
    throw new Error(`LPR scenario definition identity mismatch: expected "${scenarioId}", received "${definition.id}" / "${catalogEntry.id}".`)
  }
  assertScenarioExecutable({
    definition: catalogEntry,
    scenarioId,
  })
  return {
    definition,
    catalogEntry,
  }
}

async function executeResolvedScenario({
  definition,
  runId,
  effectiveInput,
  execution,
  signal,
}) {
  const executionContext = {
    strategyId: "legacy-position-reducer",
  }
  const executionOptions = {
    definition,
    executorRegistry: LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS,
    runId,
    input: effectiveInput,
    context: executionContext,
    signal,
  }
  return execution?.mode === "graph"
    ? executeScenarioGraph({
      ...executionOptions,
      graph: execution.graph,
      replaySequence: execution.replaySequence,
      nextStep: execution.nextStep,
      automatic: execution.automatic === true,
      selectTransition: execution.selectTransition,
      createEvent: execution.createEvent,
    })
    : executeScenario(executionOptions)
}

export async function executeLegacyPositionReducerRunnerScenario({
  runId,
  scenarioId,
  definition: suppliedDefinition,
  catalogEntry: suppliedCatalogEntry,
  input,
  execution,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  if (execution !== undefined && execution !== null && execution.mode !== "graph") {
    throw new TypeError(
      `Unsupported Legacy Position Reducer execution mode "${execution.mode ?? "missing"}".`,
    )
  }
  const { definition } = await resolveRunnerScenario({
    scenarioId,
    suppliedDefinition,
    suppliedCatalogEntry,
  })
  const effectiveInput = resolveScenarioInput({
    definition,
    input,
  })
  const result = await executeResolvedScenario({
    definition,
    runId,
    effectiveInput,
    execution,
    signal,
  })
  return result.output
}
// Compatibility exports for older scenario-runner integrations.
export const getRecoverySellerRunnerCatalog = getLegacyPositionReducerRunnerCatalog
export const executeRecoverySellerRunnerScenario = executeLegacyPositionReducerRunnerScenario
