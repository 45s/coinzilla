import { discoverScenarioDefinitions } from "../../shared/discover-scenario-definitions.js"
import {
  CONSERVATIVE_SCENARIO_CATEGORIES,
  CONSERVATIVE_SCENARIO_PRIORITIES,
  CONSERVATIVE_SCENARIO_STATUSES,
} from "./catalogs.js"

export {
  CONSERVATIVE_SCENARIO_CATEGORIES,
  CONSERVATIVE_SCENARIO_PRIORITIES,
  CONSERVATIVE_SCENARIO_STATUSES,
}
export { validateConservativeScenarioRegistry } from "./validate-registry.js"

const discoveredScenarioDefinitions = await discoverScenarioDefinitions({
  rootUrl: new URL("../", import.meta.url),
})
const scenarioIds = new Set()
for (const scenario of discoveredScenarioDefinitions) {
  if (scenarioIds.has(scenario.id)) {
    throw new Error(`Duplicate Conservative scenario ID "${scenario.id}" discovered.`)
  }
  scenarioIds.add(scenario.id)
}

export const conservativeScenarioRegistry = Object.freeze([
  ...discoveredScenarioDefinitions,
])
