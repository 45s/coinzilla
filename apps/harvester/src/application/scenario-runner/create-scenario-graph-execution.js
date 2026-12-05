import { validateScenarioGraph } from "./validate-scenario-graph.js"

const RUNNABLE_STATUSES = new Set(["READY", "PAUSED"])

function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function deepFreeze({ value }) {
  const visited = new WeakSet()
  function freeze(item) {
    if (!item || typeof item !== "object" || visited.has(item)) {
      return item
    }
    visited.add(item)
    Object.freeze(item)
    for (const child of Object.values(item)) {
      freeze(child)
    }
    return item
  }
  return freeze(value)
}

function cloneAndFreeze({ value, label }) {
  try {
    return deepFreeze({
      value: structuredClone(value),
    })
  } catch {
    throw new TypeError(`Scenario graph ${label} must contain serializable data`)
  }
}

function createSnapshot({ state }) {
  const currentNode = state.graph.nodes.find((node) => node.id === state.currentNodeId)
  return cloneAndFreeze({
    value: {
      runId: state.runId,
      status: state.status,
      currentNodeId: state.currentNodeId,
      currentNode,
      path: state.path,
      transitionsTaken: state.transitionsTaken,
      maxTransitions: state.graph.maxTransitions,
      history: state.history,
      diagnostics: state.diagnostics,
    },
    label: "execution snapshot",
  })
}

function appendDiagnostic({ state, code, message }) {
  state.diagnostics.push({
    code,
    message,
  })
}

function markExecutionFailed({ state, error }) {
  state.status = "FAILED"
  appendDiagnostic({
    state,
    code: "SCENARIO_GRAPH_STEP_FAILED",
    message: error instanceof Error ? error.message : "Scenario graph execution failed.",
  })
}

function markTransitionLimitReached({ state }) {
  state.status = "LIMIT_REACHED"
  appendDiagnostic({
    state,
    code: "SCENARIO_GRAPH_TRANSITION_LIMIT_REACHED",
    message: `Scenario graph reached its ${state.graph.maxTransitions}-transition execution bound before a terminal node.`,
  })
}

function markExecutionBlocked({ state }) {
  state.status = "BLOCKED"
  appendDiagnostic({
    state,
    code: "SCENARIO_GRAPH_NO_AVAILABLE_TRANSITIONS",
    message: `No guarded transition is currently available from node "${state.currentNodeId}".`,
  })
}

async function isGuardSatisfied({ state, transition }) {
  if (transition.guard === undefined) {
    return true
  }
  if (typeof state.evaluateGuard !== "function") {
    throw new TypeError("A guard evaluator is required for guarded scenario graph transitions.")
  }
  const satisfied = await state.evaluateGuard({
    runId: state.runId,
    transition,
    currentNodeId: state.currentNodeId,
    context: state.context,
  })
  if (typeof satisfied !== "boolean") {
    throw new TypeError("Scenario graph guard evaluators must return a boolean.")
  }
  return satisfied
}

async function resolveAvailableTransitions({ state }) {
  if (!RUNNABLE_STATUSES.has(state.status)) {
    return []
  }
  const candidates = state.graph.transitions.filter((transition) =>
    transition.from === state.currentNodeId)
  const available = []
  for (const transition of candidates) {
    if (await isGuardSatisfied({
      state,
      transition,
    })) {
      available.push(transition)
    }
  }
  return available.map((transition) => cloneAndFreeze({
    value: transition,
    label: "available transition",
  }))
}

function resolveCurrentTransition({ state, transitionId }) {
  const transition = state.graph.transitions.find((item) =>
    item.id === transitionId && item.from === state.currentNodeId)
  if (!transition) {
    throw new RangeError(`Scenario graph transition "${transitionId}" is not available from current node "${state.currentNodeId}".`)
  }
  return transition
}

function createStepRecord({ state, transition, event, result, evidence }) {
  return deepFreeze({
    value: {
      sequence: state.history.length + 1,
      fromNodeId: state.currentNodeId,
      toNodeId: transition.to,
      transitionId: transition.id,
      eventType: transition.eventType,
      event,
      result: cloneAndFreeze({
        value: result,
        label: "production result",
      }),
      evidence: cloneAndFreeze({
        value: evidence,
        label: "execution evidence",
      }),
    },
  })
}

function advanceGraphState({ state, transition, stepRecord }) {
  state.history.push(stepRecord)
  state.transitionsTaken += 1
  state.currentNodeId = transition.to
  state.path.push(transition.to)
  const targetNode = state.graph.nodes.find((node) => node.id === transition.to)
  if (targetNode.kind === "TERMINAL") {
    state.status = "COMPLETED"
  } else if (state.transitionsTaken >= state.graph.maxTransitions) {
    markTransitionLimitReached({ state })
  } else {
    state.status = "PAUSED"
  }
}

async function applyGraphStep({ state, transition, eventData }) {
  try {
    const result = await state.applyEvent({
      runId: state.runId,
      transition,
      event: eventData,
      currentNodeId: state.currentNodeId,
      context: state.context,
    })
    const evidence = await state.captureEvidence({
      runId: state.runId,
      transition,
      event: eventData,
      result,
      fromNodeId: state.currentNodeId,
      toNodeId: transition.to,
      context: state.context,
    })
    const stepRecord = createStepRecord({
      state,
      transition,
      event: eventData,
      result,
      evidence,
    })
    advanceGraphState({
      state,
      transition,
      stepRecord,
    })
    return createSnapshot({ state })
  } catch (error) {
    markExecutionFailed({
      state,
      error,
    })
    throw error
  }
}

async function executeGraphStepUnlocked({
  state,
  transitionId,
  event,
  automatic = false,
  availableTransitions,
}) {
  if (!RUNNABLE_STATUSES.has(state.status) || state.automaticExecution !== automatic) {
    throw new Error("Scenario graph cannot advance a terminal or failed execution.")
  }
  if (state.transitionsTaken >= state.graph.maxTransitions) {
    markTransitionLimitReached({ state })
    return createSnapshot({ state })
  }
  const transition = resolveCurrentTransition({
    state,
    transitionId,
  })
  const available = availableTransitions ?? await resolveAvailableTransitions({ state })
  if (!available.some((item) => item.id === transition.id)) {
    if (transition.guard !== undefined) {
      throw new Error(`Scenario graph transition "${transition.id}" guard is not satisfied.`)
    }
    throw new RangeError(`Scenario graph transition "${transition.id}" is not available from current node.`)
  }
  const eventData = cloneAndFreeze({
    value: event,
    label: "external event",
  })
  if (!isPlainRecord(eventData) || typeof eventData.type !== "string" ||
      eventData.type !== transition.eventType) {
    throw new TypeError(`External event type does not match transition event type "${transition.eventType}".`)
  }
  state.status = "RUNNING"
  return applyGraphStep({
    state,
    transition,
    eventData,
  })
}

async function executeGraphStep(options) {
  const { state } = options
  if (state.stepInProgress) {
    throw new Error("Scenario graph already has a step in progress.")
  }
  state.stepInProgress = true
  try {
    return await executeGraphStepUnlocked(options)
  } finally {
    state.stepInProgress = false
  }
}

async function executeAutomaticStep({ state, availableTransitions, selectTransition, createEvent }) {
  const transitionId = await selectTransition({
    runId: state.runId,
    snapshot: createSnapshot({ state }),
    availableTransitions,
    context: state.context,
  })
  const transition = availableTransitions.find((item) => item.id === transitionId)
  if (!transition) {
    throw new RangeError("Automatic graph transition selector did not choose an available transition.")
  }
  const event = await createEvent({
    runId: state.runId,
    transition,
    snapshot: createSnapshot({ state }),
    context: state.context,
  })
  await executeGraphStep({
    state,
    transitionId,
    event,
    automatic: true,
    availableTransitions,
  })
}

async function runAutomatically({ state, selectTransition, createEvent }) {
  if (typeof selectTransition !== "function" || typeof createEvent !== "function") {
    throw new TypeError("Automatic graph execution requires transition and event selectors.")
  }
  if (!RUNNABLE_STATUSES.has(state.status) || state.automaticExecution || state.stepInProgress) {
    throw new Error("Scenario graph cannot start automatic execution in its current state.")
  }
  state.automaticExecution = true
  try {
    while (RUNNABLE_STATUSES.has(state.status)) {
      if (state.transitionsTaken >= state.graph.maxTransitions) {
        markTransitionLimitReached({ state })
        break
      }
      const availableTransitions = await resolveAvailableTransitions({ state })
      if (availableTransitions.length === 0) {
        markExecutionBlocked({ state })
        break
      }
      await executeAutomaticStep({
        state,
        availableTransitions,
        selectTransition,
        createEvent,
      })
    }
    return createSnapshot({ state })
  } catch (error) {
    if (state.status !== "FAILED") {
      markExecutionFailed({
        state,
        error,
      })
    }
    throw error
  } finally {
    state.automaticExecution = false
  }
}

function createReplaySequence({ state }) {
  return cloneAndFreeze({
    value: state.history.map((step) => ({
      transitionId: step.transitionId,
      event: step.event,
    })),
    label: "scenario graph replay sequence",
  })
}

/**
 * Create an isolated, deterministic controller for manual or automatic graph execution.
 * @param {object} options - Canonical graph, run identity, production event and evidence ports.
 * @returns {object} Manual stepping, automatic traversal, snapshot and replay-sequence operations.
 */
export function createScenarioGraphExecution({
  graph,
  runId,
  context = {},
  applyEvent,
  captureEvidence,
  evaluateGuard,
} = {}) {
  validateScenarioGraph({ graph })
  if (typeof runId !== "string" || !runId.trim() || runId.length > 256) {
    throw new TypeError("Scenario graph execution requires a non-empty runId.")
  }
  if (typeof applyEvent !== "function" || typeof captureEvidence !== "function") {
    throw new TypeError("Scenario graph execution requires production event and evidence handlers.")
  }
  const state = {
    graph: cloneAndFreeze({
      value: graph,
      label: "canonical graph",
    }),
    runId,
    context,
    applyEvent,
    captureEvidence,
    evaluateGuard,
    currentNodeId: graph.startNodeId,
    status: "READY",
    transitionsTaken: 0,
    path: [graph.startNodeId],
    history: [],
    diagnostics: [],
    automaticExecution: false,
    stepInProgress: false,
  }
  return Object.freeze({
    getSnapshot: () => createSnapshot({ state }),
    getAvailableTransitions: () => resolveAvailableTransitions({ state }),
    step: ({ transitionId, event }) => executeGraphStep({
      state,
      transitionId,
      event,
    }),
    runAutomatically: ({ selectTransition, createEvent }) => runAutomatically({
      state,
      selectTransition,
      createEvent,
    }),
    getReplaySequence: () => createReplaySequence({ state }),
  })
}
