export function createScenarioGraphExecutionPayload({ scenario }) {
  if (!scenario?.graph) {
    return undefined
  }
  const events = scenario.when
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError(`Graph scenario "${scenario.id}" must declare its bounded HSR event path in canonical When data.`)
  }
  let currentNodeId = scenario.graph.startNodeId
  const replaySteps = events.map((event) => {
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
  return {
    mode: "graph",
    replaySequence: replaySteps.slice(0, -1),
    nextStep: replaySteps.at(-1),
  }
}
