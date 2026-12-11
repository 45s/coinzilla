import { isDeepStrictEqual } from "node:util"
import { runStopAdmissionScenario } from "../stop-admission.scenario.test.js"

export async function executeStopAdmissionScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = await runStopAdmissionScenario()
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const { scenarioId: actualScenarioId, ...actualBusinessState } = actual
  const expected = definition.then
  const assertion = Object.freeze({
    name: "production BUY/SELL evaluators preserve investment-only STOP semantics",
    passed: actualScenarioId === definition.id &&
      isDeepStrictEqual(actualBusinessState, expected),
    actual: actualBusinessState,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected: assertion.expected,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: Object.freeze([
      Object.freeze({
        id: "stop-latch",
        kind: "production-domain-function",
        label: "Latch the sticky Legacy Position Reducer STOP decision",
        source: "latchLegacyPositionReducerStop",
      }),
      Object.freeze({
        id: "buy-admission",
        kind: "production-domain-function",
        label: "Evaluate BUY and reconciliation admission under STOP",
        source: "evaluateLegacyPositionReducerBuyDecision",
      }),
      Object.freeze({
        id: "sell-admission",
        kind: "production-domain-function",
        label: "Evaluate first SELL admission without clearing STOP",
        source: "evaluateLegacyPositionReducerSellDecision",
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-domain-functions",
  })
}
