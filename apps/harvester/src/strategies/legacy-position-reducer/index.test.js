import test from "node:test"
import assert from "node:assert/strict"
import * as legacyPositionReducer from "./index.js"

const publicFunctions = [
  "createLegacyPosition",
  "createLegacyPositionAccounting",
  "calculateLegacySellQuantity",
  "recordLegacySale",
  "applyLegacySellAllocation",
  "createLegacyPositionReducerRuntimeDispatch",
  "createLegacyPositionReducerStopWorkflow",
  "createLegacyPositionReducerAccountingWorkflow",
  "evaluateLegacyPositionReducerTransitionForMarket",
  "createLegacyPositionReducerActionAuthorizer",
  "recordLegacyPositionReducerMixedSellReconciled",
  "createLegacyPositionReducerOrderSubmitter",
  "handleLegacyPositionReducerOrderStatus",
  "replayLegacyPositionReducerFill",
  "createLegacyPositionReducerOrderOwnership",
  "validateLegacyPositionReducerSubmissionOwnership",
  "validateLegacyPositionReducerMixedSellReconciledFact",
  "createLegacyPositionReducerSubmissionPolicy",
  "latchLegacyPositionReducerSubmissionFailure",
  "resolveLegacyPositionReducerTransitionEvaluator",
  "handleUnreconciledLegacyPositionReducerSell",
  "validateLegacyPositionReducerRecoverySellCancellationScope",
  "canReconcileLegacyPositionReducerUnknownSell",
  "createLegacyPositionReducerOrderEventAdapter",
]

test("exports the supported Legacy Position Reducer public API", () => {
  for (const name of publicFunctions) {
    assert.equal(
      typeof legacyPositionReducer[name],
      "function",
      `The public LPR entry point must export ${name} as a callable production function.`,
    )
  }
})
