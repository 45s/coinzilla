import test from "node:test"
import assert from "node:assert/strict"
import * as legacyPositionReducer from "./index.js"

const publicFunctions = [
  "createLegacyPositionReducerAccountingError",
  "LegacyPositionReducerAccountingError",
  "assertLegacyPositionReducerJournalReplayDeferred",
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
  "createLprOrderTraceLogger",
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

test("exports the immutable LPR accounting error-code vocabulary", () => {
  assert.equal(
    typeof legacyPositionReducer.LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
    "object",
    "The public LPR entry point must expose its stable accounting error-code vocabulary.",
  )
  assert.equal(
    Object.isFrozen(legacyPositionReducer.LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES),
    true,
    "Accounting error codes must remain immutable at the public boundary.",
  )
})
