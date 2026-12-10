import { isDeepStrictEqual } from "node:util"
import { runLegacyPositionReducerDomainScenario } from "../runners/run-domain-scenario.js"
import { legacyPositionReducerMixedSellPlanningHandlers } from "../mixed-sell-planning.scenario.test.js"
import { evaluateMixedSellFillAllocation } from "../mixed-sell-fill-allocation.scenario.test.js"

const HANDLERS = Object.freeze({
  ...legacyPositionReducerMixedSellPlanningHandlers,
  "allocate-mixed-sell-fill": ({ input }) =>
    evaluateMixedSellFillAllocation({ input }),
})

const TRACE_SOURCES = Object.freeze({
  "calculate-mixed-sell-plan": "calculateLegacyPositionReducerSellPlan",
  "calculate-verified-legacy-spot-allocation": "calculateVerifiedLegacySpotAllocation",
  "calculate-same-cross-market-sell-reservation": "allocateOrderCommitments",
  "calculate-account-wide-sell-reservation": "allocateOrderCommitments",
  "calculate-post-snapshot-sell-reservation": "allocateOrderCommitments",
  "evaluate-exchange-filter-block": "evaluateLegacyPositionReducerSellDecision",
  "evaluate-missing-required-filter": "evaluateLegacyPositionReducerSellDecision",
  "allocate-mixed-sell-fill": "createMixedSellFillAllocation",
})

function createAssertion({ actual, expected }) {
  return Object.freeze({
    name: "production LPR domain operation matches the independent scenario oracle",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createTrace({ definition, actual }) {
  const trace = []
  for (const step of definition.when) {
    trace.push(Object.freeze({
      id: `step-${trace.length + 1}`,
      kind: "production-domain-function",
      label: step.type,
      source: TRACE_SOURCES[step.type],
      inputs: definition.given[step.inputKey] ?? definition.given,
      outputs: actual,
    }))
  }
  return Object.freeze(trace)
}

export async function executeMixedSellPlanningScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const execution = await runLegacyPositionReducerDomainScenario({
    scenario: definition,
    handlers: HANDLERS,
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
    strategyId: "legacy-position-reducer",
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
    source: "production-domain-functions",
  })
}
