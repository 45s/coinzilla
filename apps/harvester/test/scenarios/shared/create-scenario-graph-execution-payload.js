function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function createExplicitPath({ scenario, steps }) {
  if (!Array.isArray(steps) || steps.length === 0 ||
      steps.length > scenario.graph.maxTransitions) {
    throw new TypeError(
      `Graph scenario "${scenario.id}" requires a non-empty explicit path within its transition bound.`,
    )
  }

  let currentNodeId = scenario.graph.startNodeId
  return steps.map((step, index) => {
    if (!isPlainRecord(step) || typeof step.transitionId !== "string" ||
        !isPlainRecord(step.event)) {
      throw new TypeError(`Graph scenario "${scenario.id}" path step ${index} is invalid.`)
    }
    const transition = scenario.graph.transitions.find((item) =>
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
    currentNodeId = transition.to
    return {
      transitionId: transition.id,
      event: structuredClone(step.event),
    }
  }).map((step, index, path) => {
    if (index === path.length - 1) {
      const terminal = scenario.graph.nodes.find((node) => node.id === currentNodeId)
      if (terminal?.kind !== "TERMINAL") {
        throw new TypeError(
          `Graph scenario "${scenario.id}" explicit HSR path must end at a terminal node.`,
        )
      }
    }
    return step
  })
}

function createInferredPath({ scenario }) {
  const events = scenario.when
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError(`Graph scenario "${scenario.id}" must declare its bounded HSR event path in canonical When data.`)
  }
  let currentNodeId = scenario.graph.startNodeId
  return events.map((event) => {
    const candidates = scenario.graph.transitions.filter((transition) =>
      transition.from === currentNodeId && transition.eventType === event.type)
    if (candidates.length !== 1) {
      throw new TypeError(
        `Graph scenario "${scenario.id}" must declare exactly one HSR transition from "${currentNodeId}" for event "${event.type}".`,
      )
    }
    const [transition] = candidates
    currentNodeId = transition.to
    return {
      transitionId: transition.id,
      event: structuredClone(event),
    }
  })
}

export function createScenarioGraphExecutionPayload({ scenario, steps } = {}) {
  if (!scenario?.graph) {
    return undefined
  }
  const replaySteps = steps === undefined
    ? createInferredPath({ scenario })
    : createExplicitPath({ scenario, steps })
  const finalTransition = scenario.graph.transitions.find((transition) =>
    transition.id === replaySteps.at(-1).transitionId)
  const terminal = scenario.graph.nodes.find((node) => node.id === finalTransition?.to)
  if (terminal?.kind !== "TERMINAL") {
    throw new TypeError(
      `Graph scenario "${scenario.id}" HSR event path must end at a terminal node.`,
    )
  }
  return {
    mode: "graph",
    replaySequence: replaySteps.slice(0, -1),
    nextStep: replaySteps.at(-1),
  }
}
