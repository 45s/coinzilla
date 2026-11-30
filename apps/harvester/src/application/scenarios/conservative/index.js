import { executeAdaRecoveryProfitScenario } from "../../../../test/scenarios/conservative/sell/ada-recovery-scenario.js"
import { executeConservativeRunnerScenario } from "./filter-lifecycle-executor.js"

export const ADA_RECOVERY_SCENARIO_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: ["caseId"],
  additionalProperties: false,
  properties: Object.freeze({
    caseId: Object.freeze({
      type: "string",
      pattern: "^(?:ada-real-recovery-profit|ada-historical-min-profit-dust)$",
    }),
  }),
})
export const ADA_RECOVERY_SCENARIO_DEFAULT_INPUT = Object.freeze({
  caseId: "ada-real-recovery-profit",
})

const FILTER_LIFECYCLE_SCENARIO_INPUT = Object.freeze({
  inputSchema: Object.freeze({
    type: "object",
    required: [],
    additionalProperties: false,
    properties: Object.freeze({}),
  }),
  input: Object.freeze({}),
})

const CONSERVATIVE_SCENARIO_EXECUTORS = Object.freeze({
  "CON-SELL-001": executeAdaRecoveryProfitScenario,
  "CON-FILTER-002": executeConservativeRunnerScenario,
})

/**
 * Resolve a canonical scenario-owned Conservative executor for DSR.
 *
 * This DSR-only registry delegates execution to the canonical scenario suite.
 * The executor owns scenario setup and assertions; production domain/application
 * behavior remains imported from the Harvester source tree.
 *
 * @param {{scenarioId: string}} input
 * @returns {((input: {runId: string, scenarioId: string, caseId: string, signal?: AbortSignal}) => Promise<object>)|undefined}
 */
export function getConservativeScenarioExecutor({ scenarioId }) {
  return CONSERVATIVE_SCENARIO_EXECUTORS[scenarioId]
}

/**
 * Return transitional DSR input metadata for a canonical Conservative scenario.
 *
 * @param {{scenarioId: string}} input
 * @returns {{inputSchema: object, input: object}|undefined}
 */
export function getConservativeScenarioInput({ scenarioId }) {
  if (scenarioId === "CON-SELL-001") {
    return Object.freeze({
      inputSchema: ADA_RECOVERY_SCENARIO_INPUT_SCHEMA,
      input: ADA_RECOVERY_SCENARIO_DEFAULT_INPUT,
    })
  }
  if (scenarioId === "CON-FILTER-002") {
    return FILTER_LIFECYCLE_SCENARIO_INPUT
  }
  return undefined
}
