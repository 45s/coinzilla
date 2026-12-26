function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function resolveExplicitTransition({ scenario, graph, step, currentNodeId, index }) {
  if (!isPlainRecord(step) || typeof step.transitionId !== "string" ||
      !isPlainRecord(step.event) || typeof step.event.type !== "string") {
    throw new TypeError(
      `Graph scenario "${scenario.id}" path step ${index} is invalid.`,
    )
  }
  const transition = graph.transitions.find((item) =>
    item.id === step.transitionId && item.from === currentNodeId)
  if (!transition) {
    throw new RangeError(
      `Graph transition "${step.transitionId}" is not available from current node "${currentNodeId}".`,
    )
  }
  if (step.event.type !== transition.eventType) {
    throw new TypeError(
      `Graph step event type must be ${transition.eventType} for transition "${transition.id}".`,
    )
  }
  return {
    transition,
    step: {
      transitionId: transition.id,
      event: structuredClone(step.event),
    },
  }
}

function createExplicitPath({ scenario, graph, steps }) {
  if (!Array.isArray(steps) || steps.length === 0 ||
      steps.length > graph.maxTransitions) {
    throw new TypeError(
      `Graph scenario "${scenario.id}" requires a non-empty explicit path within its transition bound.`,
    )
  }
  let currentNodeId = graph.startNodeId
  const replaySteps = []
  for (const [index, step] of steps.entries()) {
    const resolved = resolveExplicitTransition({
      scenario,
      graph,
      step,
      currentNodeId,
      index,
    })
    currentNodeId = resolved.transition.to
    replaySteps.push(resolved.step)
  }
  const terminal = graph.nodes.find((node) => node.id === currentNodeId)
  if (terminal?.kind !== "TERMINAL") {
    throw new TypeError(
      `Graph scenario "${scenario.id}" explicit HSR path must end at a terminal node.`,
    )
  }
  return replaySteps
}

function createInferredPath({
      scenario,
      graph,
    }) {
  const events = scenario.when
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError(
      `Graph scenario "${scenario.id}" must declare its bounded HSR event path in canonical When data.`,
    )
  }
  let currentNodeId = graph.startNodeId
  const replaySteps = []
  for (const event of events) {
    const candidates = graph.transitions.filter((transition) =>
      transition.from === currentNodeId && transition.eventType === event.type)
    if (candidates.length !== 1) {
      throw new TypeError(
        `Graph scenario "${scenario.id}" must declare exactly one HSR transition from "${currentNodeId}" for event "${event.type}".`,
      )
    }
    const [transition] = candidates
    currentNodeId = transition.to
    replaySteps.push({
      transitionId: transition.id,
      event: structuredClone(event),
    })
  }
  return replaySteps
}

export function createScenarioGraphExecutionPayload({
  scenario,
  graph = scenario?.graph,
  steps,
} = {}) {
  if (!scenario?.graph || !graph) {
    return undefined
  }
  const replaySteps = steps === undefined
    ? createInferredPath({
      scenario,
      graph,
    })
    : createExplicitPath({
      scenario,
      graph,
      steps,
    })
  const finalStep = replaySteps.at(-1)
  const finalTransition = graph.transitions.find((transition) =>
    transition.id === finalStep.transitionId)
  const terminal = graph.nodes.find((node) =>
    node.id === finalTransition?.to)
  if (terminal?.kind !== "TERMINAL") {
    throw new TypeError(
      `Graph scenario "${scenario.id}" HSR event path must end at a terminal node.`,
    )
  }
  return {
    mode: "graph",
    graph: structuredClone(graph),
    replaySequence: replaySteps.slice(0, -1),
    nextStep: finalStep,
  }
}
