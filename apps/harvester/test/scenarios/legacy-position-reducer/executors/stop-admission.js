import { isDeepStrictEqual } from "node:util"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js"
import { evaluateLegacyPositionReducerSellDecision } from "../../../../src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js"
import {
  createLegacyPositionReducerStopDecision,
  createLegacyPositionReducerStopState,
  latchLegacyPositionReducerStop,
} from "../../../../src/strategies/legacy-position-reducer/domain/stop-decision.js"
import { runLegacyPositionReducerDomainScenario } from "../runners/run-domain-scenario.js"

export async function executeStopAdmissionScenario({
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
    handlers: {
      "latch-stop": ({ input: stepInput }) => latchLegacyPositionReducerStop({
        state: createLegacyPositionReducerStopState(),
        decision: createLegacyPositionReducerStopDecision(stepInput),
      }),
      "evaluate-new-buy": ({ input: stepInput, context }) => evaluateLegacyPositionReducerBuyDecision({
        ...stepInput,
        stopState: context.stopState,
      }),
      "reconcile-existing-order": ({ input: stepInput, context }) => evaluateLegacyPositionReducerBuyDecision({
        ...stepInput,
        stopState: context.stopState,
      }),
      "evaluate-first-sell": ({ input: stepInput, context }) => evaluateLegacyPositionReducerSellDecision({
        ...stepInput,
        stopState: context.stopState,
      }),
    },
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const { stopState, buyResult, reconciliationResult, sellResult } = execution.context
  const actual = {
    scenarioId: execution.scenarioId,
    stopStatus: stopState.status,
    buyOutcome: buyResult.decision.outcome,
    buyAction: buyResult.action ?? null,
    reconciliationOutcome: reconciliationResult.decision.outcome,
    reconciliationOrderIdentity: reconciliationResult.decision.orderIdentity,
    reconciliationAction: reconciliationResult.action ?? null,
    sellOutcome: sellResult.decision.outcome,
    sellIntent: {
      side: sellResult.orderIntent.side,
      type: sellResult.orderIntent.type,
      price: sellResult.orderIntent.price,
      quantity: sellResult.orderIntent.quantity,
      quoteFeeRate: sellResult.orderIntent.quoteFeeRate,
      baseFeeRate: sellResult.orderIntent.baseFeeRate,
      feeAsset: sellResult.orderIntent.feeAsset,
      reservedRole: sellResult.orderIntent.reservedRole,
      recoveryBaseDebitQuantity: sellResult.orderIntent.plan.recoveryBaseDebitQuantity,
      legacyBaseDebitQuantity: sellResult.orderIntent.plan.legacyBaseDebitQuantity,
      requiredNetQuoteProceeds: sellResult.orderIntent.plan.requiredNetQuoteProceeds,
    },
    stopAfterSell: sellResult.stopState.status,
    originalStopDecisionPreserved: sellResult.stopState.decision === stopState.decision,
  }
  const { scenarioId, ...actualBusinessState } = actual
  const expected = definition.then
  const assertion = Object.freeze({
    name: "production BUY/SELL evaluators preserve investment-only STOP semantics",
    passed: scenarioId === definition.id &&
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
    expected,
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
