import { isDeepStrictEqual } from "node:util"
import { runRecoverySellerDomainScenario } from "../runners/run-domain-scenario.js"
import { runRecoverySellerApplicationScenario } from "../runners/run-application-scenario.js"
import { recoverySellerMixedSellFillHandlers } from "../mixed-sell-fill-allocation.scenario.test.js"

function createAssertion({ actual, expected }) {
  return Object.freeze({
    name: "production mixed-SELL accounting matches the independent canonical oracle",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

const TRACE_SOURCES = Object.freeze({
  "stage-the-same-canonical-sell-fill-from-both-sources": "stageMixedSellFillAllocation",
  "stage-a-conflicting-sell-fill-with-the-same-canonical-identity": "stageMixedSellFillAllocation",
  "allocate-mixed-sell-fill": "createMixedSellFillAllocation",
  "reconcile-terminal-mixed-sell-with-complete-canonical-partial-fill-history":
    "createRecoverySellerAccountingWorkflow.reconcileTerminalMixedSell",
  "reconcile-terminal-mixed-sell-with-durable-append-failure":
    "createRecoverySellerAccountingWorkflow.reconcileTerminalMixedSell",
  "reconcile-terminal-mixed-sell-with-incomplete-canonical-fill-history":
    "createRecoverySellerAccountingWorkflow.reconcileTerminalMixedSell",
  "reconcile-terminal-mixed-sell-after-profitability-miss":
    "createRecoverySellerAccountingWorkflow.reconcileTerminalMixedSell",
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
      outputs: actual,
    }))
  }
  return Object.freeze(trace)
}

export async function executeMixedSellFillAccountingScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const run = definition.layer === "DOMAIN"
    ? runRecoverySellerDomainScenario
    : runRecoverySellerApplicationScenario
  const execution = await run({
    scenario: definition,
    handlers: recoverySellerMixedSellFillHandlers,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = execution.results.length === 1
    ? execution.results[0]
    : execution.results
  const assertion = createAssertion({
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
    passed: assertion.passed,
    trace: createTrace({
      definition,
      actual,
    }),
    diagnostics: Object.freeze([]),
    source: definition.layer === "DOMAIN"
      ? "production-domain-functions"
      : "production-application-workflow",
  })
}
