import { isDeepStrictEqual } from "node:util"
import {
  runProductionBuyFill,
  runProductionBuyFillFailure,
} from "../production-buy-fill.scenario.test.js"

export async function executeProductionBuyFillScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const scenarioInput = definition.given.input
  const actual = scenarioInput.persistenceFailure === true
    ? await runProductionBuyFillFailure({ inMemory: true })
    : await runProductionBuyFill({
      input: scenarioInput,
      inMemory: true,
    })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const passed = isDeepStrictEqual(actual, definition.then)
  const assertion = Object.freeze({
    name: "production RS BUY Fill composition matches the independent canonical oracle",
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
    trace: Object.freeze([
      Object.freeze({
        id: "durable-order-intent",
        kind: "production-application",
        label: "Persist the owned RS BUY intent and acknowledgement",
        source: "createHarvesterStartupContext.onOperationalStateSubmissionIntent",
      }),
      Object.freeze({
        id: "canonical-buy-fill",
        kind: "production-application",
        label: "Apply the canonical BUY Fill after the Operational State Store append",
        source: "createRecoverySellerAccountingWorkflow.applyBuyFill",
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
