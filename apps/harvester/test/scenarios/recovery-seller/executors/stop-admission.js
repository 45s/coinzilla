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
  const assertion = Object.freeze({
    name: "production BUY/SELL evaluators preserve investment-only STOP semantics",
    passed: isDeepStrictEqual(actual, {
      scenarioId: definition.id,
      ...definition.then,
    }),
    actual,
    expected: {
      scenarioId: definition.id,
      ...definition.then,
    },
  })
  return Object.freeze({
    runId,
    strategyId: "RS",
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
        label: "Latch the sticky Recovery Seller STOP decision",
        source: "latchRecoverySellerStop",
      }),
      Object.freeze({
        id: "buy-admission",
        kind: "production-domain-function",
        label: "Evaluate BUY and reconciliation admission under STOP",
        source: "evaluateRecoverySellerBuyDecision",
      }),
      Object.freeze({
        id: "sell-admission",
        kind: "production-domain-function",
        label: "Evaluate first SELL admission without clearing STOP",
        source: "evaluateRecoverySellerSellDecision",
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-domain-functions",
  })
}
