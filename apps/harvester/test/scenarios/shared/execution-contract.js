import { createScenarioGraphExecution } from "../../../src/application/scenario-runner/create-scenario-graph-execution.js"
import { validateScenarioGraphForScenario } from "../../../src/application/scenario-runner/validate-scenario-graph.js"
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
    (binding.createHarvesterOptions === undefined ||
      typeof binding.createHarvesterOptions === "function") &&
    (binding.applyGraphEvent === undefined || typeof binding.applyGraphEvent === "function") &&
    (binding.captureGraphEvidence === undefined || typeof binding.captureGraphEvidence === "function") &&
    (binding.evaluateGraphGuard === undefined || typeof binding.evaluateGraphGuard === "function") &&
    Reflect.ownKeys(binding).every((key) =>
      [
        "executorId",
        "execute",
        "createHarvesterOptions",
        "applyGraphEvent",
        "captureGraphEvidence",
        "evaluateGraphGuard",
      ].includes(key))
}

/**
 * Create the strategy-neutral lookup for scenario executor IDs.
 *
 * Bindings contain executor IDs and functions only. They must not duplicate
 * scenario IDs, metadata, schemas, expected values, readiness, or coverage.
 *
 * @param {{bindings?: Array<{executorId: string, execute: (input: object) => Promise<object>, createHarvesterOptions?: (input: object) => Promise<object>, applyGraphEvent?: Function, captureGraphEvidence?: Function, evaluateGraphGuard?: Function}>}} options
 * @returns {object} Frozen strategy-neutral executor and graph-port lookup.
 */
export function createScenarioExecutorRegistry({ bindings = [] } = {}) {
  if (!Array.isArray(bindings)) {
    throw new TypeError("Scenario executor bindings must be an array")
  }
  const executors = new Map()
  const harvesterOptionsFactories = new Map()
  const graphEventHandlers = new Map()
  const graphEvidenceHandlers = new Map()
  const graphGuardEvaluators = new Map()
  for (const binding of bindings) {
    if (!isValidExecutorBinding({ binding })) {
      throw new TypeError("Each scenario executor binding requires an executorId and execute function, with no extra metadata")
    }
    if (executors.has(binding.executorId)) {
      throw new Error(`Duplicate scenario executor ID: ${binding.executorId}`)
    }
    executors.set(binding.executorId, binding.execute)
    if (binding.createHarvesterOptions !== undefined) {
      harvesterOptionsFactories.set(binding.executorId, binding.createHarvesterOptions)
    }
    if (binding.applyGraphEvent !== undefined) {
      graphEventHandlers.set(binding.executorId, binding.applyGraphEvent)
    }
    if (binding.captureGraphEvidence !== undefined) {
      graphEvidenceHandlers.set(binding.executorId, binding.captureGraphEvidence)
    }
    if (binding.evaluateGraphGuard !== undefined) {
      graphGuardEvaluators.set(binding.executorId, binding.evaluateGraphGuard)
    }
  }
  return Object.freeze({
    resolve: (executorId) => executors.get(executorId) ?? null,
    resolveHarvesterOptions: (executorId) => harvesterOptionsFactories.get(executorId) ?? null,
    resolveGraphEventHandler: (executorId) => graphEventHandlers.get(executorId) ?? null,
    resolveGraphEvidenceHandler: (executorId) => graphEvidenceHandlers.get(executorId) ?? null,
    resolveGraphGuardEvaluator: (executorId) => graphGuardEvaluators.get(executorId) ?? null,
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
    typeof executorRegistry.resolve === "function" &&
    typeof executorRegistry.resolveHarvesterOptions === "function"
}

function isGraphExecutorRegistry({ executorRegistry }) {
  return isSharedExecutorRegistry({ executorRegistry }) &&
    typeof executorRegistry.resolveGraphEventHandler === "function" &&
    typeof executorRegistry.resolveGraphEvidenceHandler === "function" &&
    typeof executorRegistry.resolveGraphGuardEvaluator === "function"
}

function isValidGraphStep({ step }) {
  return isRecord(step) &&
    typeof step.transitionId === "string" &&
    Boolean(step.transitionId.trim()) &&
    isRecord(step.event)
}

function validateGraphReplaySequence({ replaySequence, nextStep, maxTransitions }) {
  if (!Array.isArray(replaySequence) ||
      replaySequence.some((step) => !isValidGraphStep({ step }))) {
    throw new TypeError("Graph replaySequence must contain transition IDs and plain external event objects")
  }
  if (nextStep !== undefined && !isValidGraphStep({ step: nextStep })) {
    throw new TypeError("Graph nextStep must contain a transition ID and a plain external event object")
  }
  const requestedTransitions = replaySequence.length + (nextStep === undefined ? 0 : 1)
  if (requestedTransitions > maxTransitions) {
    throw new RangeError("Graph replay and next step exceed the declared transition bound")
  }
}

function validateAutomaticGraphRequest({ automatic, nextStep, selectTransition, createEvent }) {
  if (typeof automatic !== "boolean") {
    throw new TypeError("Graph automatic mode must be a boolean")
  }
  if (automatic && nextStep !== undefined) {
    throw new TypeError("Graph automatic execution cannot be combined with a manual nextStep")
  }
  if (automatic &&
      (typeof selectTransition !== "function" || typeof createEvent !== "function")) {
    throw new TypeError("Automatic graph execution requires transition and event selectors")
  }
}

function validateGraphExecutionRequest({
  definition,
  executorRegistry,
  runId,
  context,
  signal,
  graph,
  replaySequence,
  nextStep,
  automatic,
  selectTransition,
  createEvent,
}) {
  validateExecutionRequest({
    definition,
    executorRegistry,
    runId,
    context,
    signal,
  })
  const activeGraph = graph ?? definition.graph
  if (!isRecord(activeGraph)) {
    throw new TypeError("Graph execution requires a canonical scenario definition with a graph")
  }
  validateScenarioGraphForScenario({
    graph: activeGraph,
    scenario: definition,
  })
  if (!isGraphExecutorRegistry({ executorRegistry })) {
    throw new TypeError("Graph execution requires a frozen executor registry with graph event, evidence and guard ports")
  }
  validateGraphReplaySequence({
    replaySequence,
    nextStep,
    maxTransitions: activeGraph.maxTransitions,
  })
  validateAutomaticGraphRequest({
    automatic,
    nextStep,
    selectTransition,
    createEvent,
  })
}

function resolveGraphEventHandler({ executorRegistry, executorId }) {
  const handler = executorRegistry.resolveGraphEventHandler(executorId)
  if (typeof handler !== "function") {
    throw new Error(`No graph event handler is registered for "${executorId}"`)
  }
  return handler
}

function resolveGraphEvidenceHandler({ executorRegistry, executorId }) {
  const handler = executorRegistry.resolveGraphEvidenceHandler(executorId)
  if (typeof handler !== "function") {
    throw new Error(`No graph evidence handler is registered for "${executorId}"`)
  }
  return handler
}

function resolveGraphGuardEvaluator({ executorRegistry, executorId }) {
  const evaluator = executorRegistry.resolveGraphGuardEvaluator(executorId)
  return typeof evaluator === "function" ? evaluator : undefined
}

function createGraphEventInjector({ definition, runId, input, signal, graph, applyGraphEvent }) {
  return async ({ transition, event, context }) => {
    assertNotCancelled({
      signal,
      stage: "before graph event injection",
    })
    return applyGraphEvent({
      definition,
      runId,
      input,
      transition,
      event,
      context,
      signal,
      graph,
    })
  }
}

function createGraphEvidenceCapture({ definition, runId, input, signal, graph, captureGraphEvidence }) {
  return async ({ transition, event, result, fromNodeId, toNodeId, context }) => {
    assertNotCancelled({
      signal,
      stage: "before graph evidence capture",
    })
    return captureGraphEvidence({
      definition,
      runId,
      input,
      transition,
      event,
      result,
      fromNodeId,
      toNodeId,
      context,
      signal,
      graph,
    })
  }
}

function createGraphGuardPort({ definition, runId, input, signal, graph, evaluateGraphGuard }) {
  if (typeof evaluateGraphGuard !== "function") {
    return undefined
  }
  return async ({ transition, currentNodeId, context }) => {
    assertNotCancelled({
      signal,
      stage: "before graph guard evaluation",
    })
    return evaluateGraphGuard({
      definition,
      runId,
      input,
      transition,
      currentNodeId,
      context,
      signal,
      graph,
    })
  }
}

function createGraphRuntimeExecutor({
  definition,
  runId,
  input,
  signal,
  graph,
  applyGraphEvent,
  captureGraphEvidence,
  evaluateGraphGuard,
  replaySequence,
  nextStep,
  automatic,
  selectTransition,
  createEvent,
}) {
  const applyEvent = createGraphEventInjector({
    definition,
    runId,
    input,
    signal,
    graph,
    applyGraphEvent,
  })
  const captureEvidence = createGraphEvidenceCapture({
    definition,
    runId,
    input,
    signal,
    graph,
    captureGraphEvidence,
  })
  const evaluateGuard = createGraphGuardPort({
    definition,
    runId,
    input,
    signal,
    graph,
    evaluateGraphGuard,
  })
  return async ({ context: runtimeContext }) => {
    const execution = createScenarioGraphExecution({
      graph,
      runId,
      context: runtimeContext,
      applyEvent,
      captureEvidence,
      evaluateGuard,
    })
    return replayScenarioGraph({
      execution,
      replaySequence,
      nextStep,
      automatic,
      selectTransition,
      createEvent,
    })
  }
}

async function replayScenarioGraph({
  execution,
  replaySequence,
  nextStep,
  automatic,
  selectTransition,
  createEvent,
}) {
  for (const replayStep of replaySequence) {
    await execution.step(replayStep)
  }
  if (nextStep !== undefined) {
    await execution.step(nextStep)
  }
  if (automatic) {
    await execution.runAutomatically({
      selectTransition,
      createEvent,
    })
  }
  return execution.getSnapshot()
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

function resolveHarvesterOptionsFactory({ executorRegistry, executorId }) {
  return executorRegistry.resolveHarvesterOptions(executorId)
}

async function executeWithProductionHarvester({
  execute,
  createHarvesterOptions,
  definition,
  runId,
  input,
  context,
  signal,
}) {
  const harvesterOptions = await createHarvesterOptions({
    definition,
    runId,
    input,
    context,
    signal,
  })
  if (!isRecord(harvesterOptions)) {
    throw new TypeError("Harvester runtime options factory must return a plain object")
  }

  const { harvesterScenarioOrchestrator, ...executorContext } = context
  const orchestrate = typeof harvesterScenarioOrchestrator === "function"
    ? harvesterScenarioOrchestrator
    : (await import("./create-harvester-scenario-orchestrator.js"))
      .createHarvesterScenarioOrchestrator()

  return orchestrate({
    harvesterOptions,
    executeScenario: ({ harvester, scenarioContext }) => execute({
      definition,
      runId,
      input,
      context: {
        ...executorContext,
        harvester,
        scenarioContext,
      },
      signal,
    }),
  })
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
export async function executeScenario({ definition, executorRegistry, runId, input = null, context = {}, signal } = {}) {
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
  const createHarvesterOptions = resolveHarvesterOptionsFactory({
    executorRegistry,
    executorId,
  })
  const output = createHarvesterOptions
    ? await executeWithProductionHarvester({
      execute,
      createHarvesterOptions,
      definition,
      runId,
      input,
      context,
      signal,
    })
    : await execute({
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

/**
 * Execute a canonical graph through the shared production Harvester runtime.
 *
 * Manual hosts replay the accepted event prefix in a fresh runtime and then
 * inject one selected event. HSR supplies bounded automatic selectors.
 *
 * @param {object} options - Canonical definition, graph executor registry and run controls.
 * @returns {Promise<object>} Graph status and serializable per-step production evidence.
 */
function resolveGraphExecutorPorts({
    executorRegistry,
    executorId,
  }) {
  const createHarvesterOptions = resolveHarvesterOptionsFactory({
    executorRegistry,
    executorId,
  })
  if (typeof createHarvesterOptions !== "function") {
    throw new Error(`Graph execution requires a production Harvester options factory for "${executorId}"`)
  }
  return {
    createHarvesterOptions,
    applyGraphEvent: resolveGraphEventHandler({
      executorRegistry,
      executorId,
    }),
    captureGraphEvidence: resolveGraphEvidenceHandler({
      executorRegistry,
      executorId,
    }),
    evaluateGraphGuard: resolveGraphGuardEvaluator({
      executorRegistry,
      executorId,
    }),
  }
}

async function runGraphInProduction({
  execute,
  createHarvesterOptions,
  definition,
  graph,
  runId,
  input,
  context,
  signal,
  executorId,
}) {
  const output = await executeWithProductionHarvester({
    execute,
    createHarvesterOptions,
    definition,
    runId,
    input,
    context,
    signal,
  })
  assertNotCancelled({
    signal,
    stage: "during graph executor invocation",
  })
  return createGraphExecutionResult({
    definition,
    graph,
    runId,
    executorId,
    output,
  })
}

function createGraphExecutionResult({ definition, graph, runId, executorId, output }) {
  assertExecutorOutput({
    output,
    executorId,
  })
  if (typeof output.status !== "string") {
    throw new TypeError("Graph execution controller must return a status")
  }
  const history = Array.isArray(output.history) ? output.history : []
  const assertions = history.flatMap((step) =>
    Array.isArray(step.evidence?.assertions) ? step.evidence.assertions : [])
  const trace = history.flatMap((step) =>
    Array.isArray(step.evidence?.trace) ? step.evidence.trace : [])
  const lastEvidence = history.at(-1)?.evidence
  const businessOutput = lastEvidence?.businessState ?? {}
  const terminal = graph.nodes.find((node) => node.id === output.currentNodeId)
  const expectedBusinessState = terminal?.kind === "TERMINAL"
    ? terminal.expectedState ?? definition.then
    : definition.then
  const graphOutput = Object.freeze({
    ...output,
    scenarioId: definition.id,
    source: lastEvidence?.source ?? "production-graph-executor",
    output: businessOutput,
    expected: expectedBusinessState,
    assertions: Object.freeze(assertions),
    trace: Object.freeze(trace),
    passed: assertions.length > 0 && assertions.every((assertion) =>
      assertion?.passed === true &&
      typeof assertion.name === "string" &&
      Object.hasOwn(assertion, "actual") &&
      Object.hasOwn(assertion, "expected")),
  })
  return Object.freeze({
    runId,
    scenarioId: definition.id,
    executorId,
    status: output.status,
    output: graphOutput,
  })
}

/**
 * Execute a canonical graph through the shared production Harvester runtime.
 *
 * Manual hosts replay the accepted event prefix in a fresh runtime and then
 * inject one selected event. HSR supplies bounded automatic selectors.
 *
 * @param {object} options - Canonical definition, graph executor registry and run controls.
 * @returns {Promise<object>} Graph status and serializable per-step production evidence.
 */
async function executeValidatedScenarioGraph({
  definition,
  executorRegistry,
  runId,
  input,
  context,
  signal,
  graph,
  replaySequence,
  nextStep,
  automatic,
  selectTransition,
  createEvent,
}) {
  const { executorId } = definition.execution
  const graphPorts = resolveGraphExecutorPorts({
    executorRegistry,
    executorId,
  })
  const resolvedGraph = graph ?? definition.graph
  const execute = createGraphRuntimeExecutor({
    definition,
    runId,
    input,
    signal,
    graph: resolvedGraph,
    ...graphPorts,
    replaySequence,
    nextStep,
    automatic,
    selectTransition,
    createEvent,
  })
  return runGraphInProduction({
    execute,
    createHarvesterOptions: graphPorts.createHarvesterOptions,
    definition,
    graph: resolvedGraph,
    runId,
    input,
    context,
    signal,
    executorId,
  })
}

export async function executeScenarioGraph({
  definition,
  executorRegistry,
  runId,
  input = null,
  context = {},
  signal,
  graph,
  replaySequence = [],
  nextStep,
  automatic = false,
  selectTransition,
  createEvent,
} = {}) {
  validateGraphExecutionRequest({
    definition,
    executorRegistry,
    runId,
    context,
    signal,
    graph,
    replaySequence,
    nextStep,
    automatic,
    selectTransition,
    createEvent,
  })
  assertNotCancelled({
    signal,
    stage: "before graph executor invocation",
  })
  return executeValidatedScenarioGraph({
    definition,
    executorRegistry,
    runId,
    input,
    context,
    signal,
    graph,
    replaySequence,
    nextStep,
    automatic,
    selectTransition,
    createEvent,
  })
}
