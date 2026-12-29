import { discoverScenarioDefinitions } from "../../shared/discover-scenario-definitions.js"

const discoveredScenarioDefinitions = await discoverScenarioDefinitions({
  rootUrl: new URL("../", import.meta.url),
})
const scenarioIds = new Set()
for (const scenario of discoveredScenarioDefinitions) {
  if (scenarioIds.has(scenario.id)) {
    throw new Error(`Duplicate Grid scenario ID "${scenario.id}" discovered.`)
  }
  scenarioIds.add(scenario.id)
}

export const gridScenarioRegistry = Object.freeze([
  ...discoveredScenarioDefinitions,
])
