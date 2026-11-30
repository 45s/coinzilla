import { executeAdaRecoveryProfitScenario } from "./ada-recovery-scenario.js"

const CONSERVATIVE_SCENARIO_EXECUTORS = Object.freeze({
  "CON-SELL-001": executeAdaRecoveryProfitScenario,
})

/**
 * Resolve an application-owned Conservative scenario executor.
 *
 * Scenario definitions, fixtures and expected outcomes remain in the
 * Conservative test suite. This registry only connects the DSR application
 * adapter to the production-flow executor for a declared scenario.
 *
 * @param {{scenarioId: string}} input
 * @returns {Function|undefined}
 */
export function getConservativeScenarioExecutor({ scenarioId }) {
  return CONSERVATIVE_SCENARIO_EXECUTORS[scenarioId]
}
