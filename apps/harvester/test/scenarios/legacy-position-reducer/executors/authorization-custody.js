import { isDeepStrictEqual } from "node:util"
import {
  authorizationCustodyApplicationHandlers,
  authorizationCustodyDomainHandlers,
} from "../authorization-custody.scenario.test.js"
import { runLegacyPositionReducerDomainScenario } from "../runners/run-domain-scenario.js"
import { runLegacyPositionReducerApplicationScenario } from "../runners/run-application-scenario.js"

function matchesExpected({ actual, expected }) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return false
    }
    for (const [index, value] of expected.entries()) {
      if (!matchesExpected({
        actual: actual[index],
        expected: value,
      })) {
        return false
      }
    }
    return true
  }
  if (expected !== null && typeof expected === "object") {
    return actual !== null &&
      typeof actual === "object" &&
      !Array.isArray(actual) &&
      Object.entries(expected).every(([key, value]) =>
        Object.hasOwn(actual, key) && matchesExpected({
          actual: actual[key],
          expected: value,
        }))
  }
  return isDeepStrictEqual(actual, expected)
}

function createAssertion({ actual, expected }) {
  return Object.freeze({
    name: "production custody result matches the independent canonical oracle",
    passed: matchesExpected({
      actual,
      expected,
    }),
    actual,
    expected,
  })
}

const TRACE_SOURCES = Object.freeze({
  "create-legacy-position": "createLegacyPosition",
  "record-legacy-sale": "recordLegacySale",
  "calculate-verified-legacy-spot-allocation": "calculateVerifiedLegacySpotAllocation",
  "block-sell-above-verified-spot": "allocateOrderCommitments",
  "reject-external-buy-fill": "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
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
      source: TRACE_SOURCES[step.type] ?? step.type,
      inputs: definition.given[step.inputKey] ?? definition.given,
      outputs: actual,
    }))
  }
  return Object.freeze(trace)
}

export async function executeAuthorizationCustodyScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const domain = definition.layer === "DOMAIN"
  const execution = await (domain
    ? runLegacyPositionReducerDomainScenario
    : runLegacyPositionReducerApplicationScenario)({
    scenario: definition,
    handlers: domain
      ? authorizationCustodyDomainHandlers
      : authorizationCustodyApplicationHandlers,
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
    source: domain
      ? "production-domain-functions"
      : "production-application-workflow",
  })
}
