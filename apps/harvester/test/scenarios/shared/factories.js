import { defineScenario } from "./define-scenario.js"

export function createScenarioDefinition(definition = {}) {
  return defineScenario({
    tags: [],
    preconditions: [],
    initialState: {},
    inputEvents: [],
    expectedState: {},
    expectedOrders: [],
    expectedAccounting: {},
    expectedSideEffects: {},
    invariants: [],
    relatedRequirements: [],
    relatedCriticalBehaviors: [],
    relatedSourceFiles: [],
    relatedExistingTests: [],
    ...definition,
  })
}
