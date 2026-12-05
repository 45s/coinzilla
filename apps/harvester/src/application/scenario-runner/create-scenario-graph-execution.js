export function createScenarioGraphExecution() {
  return Object.freeze({
    getSnapshot: () => Object.freeze({
      status: "UNIMPLEMENTED",
    }),
    getAvailableTransitions: async () => [],
    step: async () => null,
    runAutomatically: async () => null,
    getReplaySequence: () => [],
  })
}
