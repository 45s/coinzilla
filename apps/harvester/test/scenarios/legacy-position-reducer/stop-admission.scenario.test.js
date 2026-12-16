import nodeTest from "node:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"


import assert from "node:assert/strict"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js"
import { evaluateLegacyPositionReducerSellDecision } from "../../../src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js"
import {
  createLegacyPositionReducerStopDecision,
  createLegacyPositionReducerStopState,
  latchLegacyPositionReducerStop,
} from "../../../src/strategies/legacy-position-reducer/domain/stop-decision.js"
import { runLegacyPositionReducerDomainScenario } from "./runners/run-domain-scenario.js"
import { legacyPositionReducerStopAdmissionScenario } from "./registry/index.js"

const isDirectTestExecution = process.env.NODE_TEST_CONTEXT !== undefined &&
  resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)
const test = (...args) => {
  if (isDirectTestExecution) {
    nodeTest(...args)
  }
}


export async function runStopAdmissionScenario() {
  const execution = await runLegacyPositionReducerDomainScenario({
    scenario: legacyPositionReducerStopAdmissionScenario,
    handlers: {
      "latch-stop": ({ input }) => latchLegacyPositionReducerStop({
        state: createLegacyPositionReducerStopState(),
        decision: createLegacyPositionReducerStopDecision(input),
      }),
      "evaluate-new-buy": ({ input, context }) => evaluateLegacyPositionReducerBuyDecision({
        ...input,
        stopState: context.stopState,
      }),
      "reconcile-existing-order": ({ input, context }) => evaluateLegacyPositionReducerBuyDecision({
        ...input,
        stopState: context.stopState,
      }),
      "evaluate-first-sell": ({ input, context }) => evaluateLegacyPositionReducerSellDecision({
        ...input,
        stopState: context.stopState,
      }),
    },
  })
  const { stopState, buyResult, reconciliationResult, sellResult } = execution.context
  return {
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
}

test("RS-009-001: sticky STOP blocks BUY spending while preserving reconciliation and eligible first SELL", async () => {
  const actual = await runStopAdmissionScenario()
  assert.deepEqual(actual, {
    scenarioId: legacyPositionReducerStopAdmissionScenario.id,
    ...legacyPositionReducerStopAdmissionScenario.then,
  }, "RS-009-001 must prove investment-only STOP semantics with exact BUY, reconciliation identity, SELL economics, and sticky STOP assertions.")
})
