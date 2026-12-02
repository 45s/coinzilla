import { isDeepStrictEqual } from "node:util"
import {
  recoverySellerBuyApplicationHandlers,
  recoverySellerBuyDomainHandlers,
} from "../buy-accounting.scenario.test.js"
import { runRecoverySellerDomainScenario } from "../runners/run-domain-scenario.js"
import { runRecoverySellerApplicationScenario } from "../runners/run-application-scenario.js"

const TRACE_SOURCES = Object.freeze({
  "evaluate-recovery-buy-policy-scenario": "evaluateRecoverySellerBuyDecision",
  "apply-recovery-buy-scenario": "createRecoverySellerAccountingWorkflow.applyBuyFill",
  "apply-recovery-buy-fee-record-scenarios":
    "createRecoverySellerAccountingWorkflow.applyBuyFill",
  "evaluate-initial-buy-and-accounting-scenario":
    "createRecoverySellerAccountingWorkflow.applyBuyFill",
  "reject-invalid-buy-fill-ownership":
    "createRecoverySellerAccountingWorkflow.applyBuyFill",
  "validate-rejected-buy-fill-values":
    "createRecoverySellerAccountingWorkflow.applyBuyFill",
  "process-recovery-buy-order-event-orderings": "makeOrderEventWorkflow",
  "submit-recovery-buy-with-unknown-outcome": "createRecoverySellerOrderSubmitter",
  "evaluate-recovery-buy-budget-isolation": "createRecoverySellerActionAuthorizer",
})

function createTrace({ definition, actual }) {
  const trace = []
  for (const step of definition.when) {
    trace.push(Object.freeze({
      id: `step-${trace.length + 1}`,
      kind: definition.layer === "DOMAIN"
        ? "production-domain-function"
        : "production-application-workflow",
      label: step.type,
      source: TRACE_SOURCES[step.type],
      inputs: definition.given[step.inputKey] ?? definition.given,
      outputs: actual,
    }))
  }
  return Object.freeze(trace)
}

export async function executeBuyAccountingScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const domain = definition.layer === "DOMAIN"
  const run = domain
    ? runRecoverySellerDomainScenario
    : runRecoverySellerApplicationScenario
  const handlers = domain
    ? recoverySellerBuyDomainHandlers
    : recoverySellerBuyApplicationHandlers
  const execution = await run({
    scenario: definition,
    handlers,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = execution.results[0]
  const passed = isDeepStrictEqual(actual, definition.then)
  const assertion = Object.freeze({
    name: "production BUY accounting result matches the independent canonical oracle",
    passed,
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "RS",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected: definition.then,
    assertions: Object.freeze([assertion]),
    passed,
    trace: createTrace({
      definition,
      actual,
    }),
    diagnostics: Object.freeze([]),
    source: domain
      ? "production-domain-functions"
      : "production-application-workflow",
  })
}
