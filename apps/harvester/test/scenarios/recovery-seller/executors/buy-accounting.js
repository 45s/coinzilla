import { isDeepStrictEqual } from "node:util"
import {
  legacyPositionReducerBuyApplicationHandlers,
  legacyPositionReducerBuyDomainHandlers,
} from "../buy-accounting.scenario.test.js"
import { runLegacyPositionReducerDomainScenario } from "../runners/run-domain-scenario.js"
import { runLegacyPositionReducerApplicationScenario } from "../runners/run-application-scenario.js"

const TRACE_SOURCES = Object.freeze({
  "evaluate-recovery-buy-policy-scenario": "evaluateLegacyPositionReducerBuyDecision",
  "apply-recovery-buy-scenario": "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  "apply-recovery-buy-fee-record-scenarios":
    "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  "evaluate-initial-buy-and-accounting-scenario":
    "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  "reject-invalid-buy-fill-ownership":
    "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  "validate-rejected-buy-fill-values":
    "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  "process-recovery-buy-order-event-orderings": "makeOrderEventWorkflow",
  "submit-recovery-buy-with-unknown-outcome": "createLegacyPositionReducerOrderSubmitter",
  "evaluate-recovery-buy-budget-isolation": "createLegacyPositionReducerActionAuthorizer",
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
    ? runLegacyPositionReducerDomainScenario
    : runLegacyPositionReducerApplicationScenario
  const handlers = domain
    ? legacyPositionReducerBuyDomainHandlers
    : legacyPositionReducerBuyApplicationHandlers
  const execution = await run({
    scenario: definition,
    handlers,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const [actual] = execution.results
  const passed = isDeepStrictEqual(actual, definition.then)
  const assertion = Object.freeze({
    name: "production BUY accounting result matches the independent canonical oracle",
    passed,
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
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
