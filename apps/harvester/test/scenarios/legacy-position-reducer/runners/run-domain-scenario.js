import { executeLegacyPositionReducerScenarioSteps } from "./execute-scenario-steps.js"

/**
 * Run a DOMAIN scenario through real domain operations supplied as handlers.
 * This boundary rejects APPLICATION scenarios so a domain test cannot claim
 * application orchestration evidence.
 *
 * @param {object} input Scenario and registered operation handlers.
 * @param {object} input.scenario Registered scenario record.
 * @param {object} input.handlers Explicit domain operation handlers.
 * @returns {Promise<object>} Scenario identity and ordered execution results.
 */
export async function runLegacyPositionReducerDomainScenario({ scenario, handlers } = {}) {
  if (!scenario || typeof scenario !== "object" || Array.isArray(scenario)) {
    throw new TypeError("Legacy Position Reducer DOMAIN runner requires a scenario record")
  }
  if (scenario.layer !== "DOMAIN") {
    throw new Error("Legacy Position Reducer DOMAIN runner cannot execute a non-DOMAIN scenario")
  }
  const execution = await executeLegacyPositionReducerScenarioSteps({
    steps: scenario.when,
    handlers,
    initialContext: scenario.given,
  })

  const report = Object.freeze({
    scenarioId: scenario.id,
    test: scenario.test ?? null,
    status: scenario.status ?? "UNREGISTERED",
    evidence: scenario.evidence ?? null,
    result: execution.results,
  })

  return Object.freeze({
    scenarioId: scenario.id,
    layer: scenario.layer,
    report,
    results: execution.results,
    context: execution.context,
  })
}

// Compatibility export for historical scenario-runner integrations; it resolves to the canonical LPR runner.
export const runRecoverySellerDomainScenario = runLegacyPositionReducerDomainScenario
