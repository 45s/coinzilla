import { CG_CONSERVATIVE_SCENARIO_DETAILS_PART_ONE } from "../../../../src/application/scenarios/conservative/catalog/cg-conservative-scenario-catalog.part-one.js"
import { CG_CONSERVATIVE_SCENARIO_DETAILS_PART_TWO } from "../../../../src/application/scenarios/conservative/catalog/cg-conservative-scenario-catalog.part-two.js"
import { CG_CONSERVATIVE_SCENARIO_DETAILS_PART_THREE } from "../../../../src/application/scenarios/conservative/catalog/cg-conservative-scenario-catalog.part-three.js"
import { CG_CONSERVATIVE_SCENARIO_DETAILS_PART_FOUR } from "../../../../src/application/scenarios/conservative/catalog/cg-conservative-scenario-catalog.part-four.js"
import { getConservativeScenarioInput } from "../../../../src/application/scenarios/conservative/index.js"

const EXECUTION_BLOCK_REASON = "No scenario-specific Conservative production-flow adapter and executable input schema are registered."
function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value
  }
  for (const child of Object.values(value)) {
    deepFreeze(child)
  }
  return Object.freeze(value)
}

const DEFAULT_CONSERVATIVE_SCENARIO_DETAILS = Object.freeze({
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
})

const CG_CONSERVATIVE_SCENARIO_DETAILS = Object.freeze([
  ...CG_CONSERVATIVE_SCENARIO_DETAILS_PART_ONE,
  ...CG_CONSERVATIVE_SCENARIO_DETAILS_PART_TWO,
  ...CG_CONSERVATIVE_SCENARIO_DETAILS_PART_THREE,
  ...CG_CONSERVATIVE_SCENARIO_DETAILS_PART_FOUR,
].map((details) => deepFreeze({
  ...structuredClone(DEFAULT_CONSERVATIVE_SCENARIO_DETAILS),
  ...structuredClone(details),
})))

/**
 * Return the read-only Conservative scenario inventory for the Dashboard Scenario Runner.
 *
 * @returns {{strategyId: string, strategyName: string, scenarios: object[]}}
 */
export function getCgConservativeScenarioRegistration() {
  const scenarios = CG_CONSERVATIVE_SCENARIO_DETAILS.map((details) => {
    const {
      inputSchema,
      input,
      ...domainDetails
    } = details
    const applicationInput = getConservativeScenarioInput({ scenarioId: details.id })
    const resolvedInputSchema = applicationInput?.inputSchema ?? inputSchema
    const resolvedInput = applicationInput?.input ?? input
    const executable = resolvedInputSchema !== undefined && resolvedInput !== undefined
    return {
      id: details.id,
      name: details.title,
      layer: executable ? "APPLICATION" : "DOMAIN",
      status: details.coverageStatus,
      executionStatus: executable ? "EXECUTABLE" : "BLOCKED",
      executable,
      ...(resolvedInputSchema === undefined ? {} : { inputSchema: resolvedInputSchema }),
      ...(resolvedInput === undefined ? {} : { input: resolvedInput }),
      readinessReasons: executable ? [] : [EXECUTION_BLOCK_REASON],
      details: domainDetails,
    }
  })
  return deepFreeze({
    strategyId: "CG-conservative",
    strategyName: "Conservative",
    scenarios,
  })
}
