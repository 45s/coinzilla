import { conservativeScenarioRegistry } from "./index.js"
import { CONSERVATIVE_SCENARIO_EXECUTORS } from "../executors/registry.js"

const STRATEGY_ID = "CG-conservative"
const STRATEGY_KEY = "CG_CONSERVATIVE"
const STRATEGY_NAME = "Conservative"
const EXECUTION_BLOCK_REASON = "No canonical production-flow executor and validated input contract are registered."

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value
  }
  for (const child of Object.values(value)) {
    deepFreeze(child)
  }
  return Object.freeze(value)
}

function hasRegisteredExecutor({ execution, executorRegistry }) {
  return typeof execution?.executorId === "string" &&
    typeof executorRegistry?.resolve === "function" &&
    typeof executorRegistry.resolve(execution.executorId) === "function"
}

function getReadinessReasons({ declaredExecutable, executorId, hasExecutorBinding }) {
  if (declaredExecutable !== true) {
    return [EXECUTION_BLOCK_REASON]
  }
  if (!hasExecutorBinding) {
    return [`No registered executor binding is available for "${executorId}".`]
  }
  return []
}

function assertDeclaredExecutionContract({ definition, hasExecutionContract, hasInputContract }) {
  if (definition.executable === true && (!hasExecutionContract || !hasInputContract)) {
    throw new Error(`Conservative scenario "${definition.id}" is marked executable without a complete executor/input contract`)
  }
}

function projectScenario({ definition, executorRegistry }) {
  const {
    inputSchema,
    input,
    execution,
    executable: declaredExecutable,
    ...domainDetails
  } = definition
  const hasExecutionContract = typeof execution?.executorId === "string" &&
    execution.executorId.trim().length > 0
  const hasInputContract = inputSchema !== undefined && input !== undefined
  assertDeclaredExecutionContract({
    definition,
    hasExecutionContract,
    hasInputContract,
  })
  const hasExecutorBinding = hasRegisteredExecutor({
    execution,
    executorRegistry,
  })
  const executable = declaredExecutable === true && hasExecutionContract &&
    hasInputContract && hasExecutorBinding
  return {
    id: definition.id,
    name: definition.title,
    layer: executable ? "APPLICATION" : "DOMAIN",
    status: definition.coverageStatus,
    executionStatus: executable ? "EXECUTABLE" : "BLOCKED",
    executable,
    ...(execution === undefined ? {} : { execution }),
    ...(inputSchema === undefined ? {} : { inputSchema }),
    ...(input === undefined ? {} : { input }),
    readinessReasons: getReadinessReasons({
      declaredExecutable,
      executorId: execution?.executorId,
      hasExecutorBinding,
    }),
    details: domainDetails,
  }
}

export function getCgConservativeScenarioRegistration({
  executorRegistry = CONSERVATIVE_SCENARIO_EXECUTORS,
} = {}) {
  const scenarios = conservativeScenarioRegistry.map((definition) => projectScenario({
    definition,
    executorRegistry,
  }))
  return deepFreeze({
    strategyId: STRATEGY_ID,
    strategyKey: STRATEGY_KEY,
    strategyName: STRATEGY_NAME,
    scenarios,
  })
}
