function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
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
    if (!isRecord(binding) || typeof binding.executorId !== "string" ||
        !binding.executorId.trim() || typeof binding.execute !== "function") {
      throw new TypeError("Each scenario executor binding requires an executorId and execute function")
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
  if (!isRecord(definition) || typeof definition.id !== "string" ||
      typeof definition.execution?.executorId !== "string" ||
      !definition.execution.executorId.trim()) {
    throw new TypeError("Scenario execution requires a canonical definition with execution.executorId")
  }
  if (!executorRegistry || typeof executorRegistry.resolve !== "function") {
    throw new TypeError("Scenario execution requires a shared executor registry")
  }
  if (typeof runId !== "string" || !runId.trim()) {
    throw new TypeError("Scenario execution requires a run ID")
  }
  if (!isRecord(context)) {
    throw new TypeError("Scenario execution context must be a plain object")
  }
  if (signal?.aborted) {
    throw new Error("Scenario execution was cancelled before executor invocation")
  }

  const executorId = definition.execution.executorId
  const execute = executorRegistry.resolve(executorId)
  if (typeof execute !== "function") {
    throw new Error(`No scenario executor is registered for "${executorId}"`)
  }
  const output = await execute({
    definition,
    runId,
    input,
    context,
    signal,
  })
  if (signal?.aborted) {
    throw new Error("Scenario execution was cancelled during executor invocation")
  }
  if (!isRecord(output)) {
    throw new TypeError(`Scenario executor "${executorId}" must return a plain result object`)
  }
  return Object.freeze({
    runId,
    scenarioId: definition.id,
    executorId,
    status: "COMPLETED",
    output,
  })
}
