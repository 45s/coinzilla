import { isCanonicalScenarioDefinition } from "./define-scenario.js"

const EXECUTOR_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

function isRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function isValidExecutorBinding({ binding }) {
  return isRecord(binding) &&
    typeof binding.executorId === "string" &&
    EXECUTOR_ID_PATTERN.test(binding.executorId) &&
    typeof binding.execute === "function" &&
    Reflect.ownKeys(binding).every((key) => key === "executorId" || key === "execute")
}

/**
 * Create the strategy-neutral lookup for scenario executor IDs.
 *
 * Bindings contain executor IDs and functions only. They must not duplicate
 * scenario IDs, metadata, schemas, expected values, readiness, or coverage.
 *
 * @param {{bindings?: Array<{executorId: string, execute: Function}>}} options
 * @returns {{resolve: (executorId: string) => Function | null, list: () => string[]}}
 */
export function createScenarioExecutorRegistry({ bindings = [] } = {}) {
  if (!Array.isArray(bindings)) {
    throw new TypeError("Scenario executor bindings must be an array")
  }
  const executors = new Map()
  for (const binding of bindings) {
    if (!isValidExecutorBinding({ binding })) {
      throw new TypeError("Each scenario executor binding requires an executorId and execute function, with no extra metadata")
    }
    if (executors.has(binding.executorId)) {
      throw new Error(`Duplicate scenario executor ID: ${binding.executorId}`)
    }
    executors.set(binding.executorId, binding.execute)
  }
  return Object.freeze({
    resolve: (executorId) => executors.get(executorId) ?? null,
    list: () => Object.freeze([...executors.keys()].sort()),
  })
}

function isCanonicalDefinition({ definition }) {
  return isCanonicalScenarioDefinition(definition) &&
    isRecord(definition) &&
    Object.isFrozen(definition) &&
    isRecord(definition.execution) &&
    Object.isFrozen(definition.execution) &&
    typeof definition.id === "string" &&
    typeof definition.execution.executorId === "string" &&
    EXECUTOR_ID_PATTERN.test(definition.execution.executorId) &&
    Reflect.ownKeys(definition.execution).every((key) => key === "executorId")
}

function isSharedExecutorRegistry({ executorRegistry }) {
  return executorRegistry !== null &&
    typeof executorRegistry === "object" &&
    Object.isFrozen(executorRegistry) &&
    typeof executorRegistry.resolve === "function"
}

function isValidCancellationSignal({ signal }) {
  return signal !== null &&
    typeof signal === "object" &&
    typeof signal.aborted === "boolean"
}

function validateExecutionRequest({ definition, executorRegistry, runId, context, signal }) {
  if (!isCanonicalDefinition({ definition })) {
    throw new TypeError("Scenario execution requires a canonical definition with execution.executorId; the definition must be immutable")
  }
  if (!isSharedExecutorRegistry({ executorRegistry })) {
    throw new TypeError("Scenario execution requires a frozen shared executor registry")
  }
  if (typeof runId !== "string" || !runId.trim()) {
    throw new TypeError("Scenario execution requires a run ID")
  }
  if (!isRecord(context)) {
    throw new TypeError("Scenario execution context must be a plain object")
  }
  if (signal !== undefined && !isValidCancellationSignal({ signal })) {
    throw new TypeError("Scenario execution signal must expose a boolean aborted state")
  }
}

function assertNotCancelled({ signal, stage }) {
  if (signal?.aborted) {
    throw new Error(`Scenario execution was cancelled ${stage}`)
  }
}

function resolveExecutor({ executorRegistry, executorId }) {
  const execute = executorRegistry.resolve(executorId)
  if (typeof execute !== "function") {
    throw new Error(`No scenario executor is registered for "${executorId}"`)
  }
  return execute
}

function assertExecutorOutput({ output, executorId }) {
  if (!isRecord(output)) {
    throw new TypeError(`Scenario executor "${executorId}" must return a plain result object`)
  }
}

/**
 * Execute one canonical scenario through its declared executor.
 *
 * Runner lifecycle, isolation, cancellation and persistence remain the
 * responsibility of the caller; this function defines only the shared
 * definition-to-executor contract.
 */
export async function executeScenario({
  definition,
  executorRegistry,
  runId,
  input = null,
  context = {},
  signal,
} = {}) {
  validateExecutionRequest({
    definition,
    executorRegistry,
    runId,
    context,
    signal,
  })
  assertNotCancelled({
    signal,
    stage: "before executor invocation",
  })
  const { executorId } = definition.execution
  const execute = resolveExecutor({
    executorRegistry,
    executorId,
  })
  const output = await execute({
    definition,
    runId,
    input,
    context,
    signal,
  })
  assertNotCancelled({
    signal,
    stage: "during executor invocation",
  })
  assertExecutorOutput({
    output,
    executorId,
  })
  return Object.freeze({
    runId,
    scenarioId: definition.id,
    executorId,
    status: "COMPLETED",
    output,
  })
}
