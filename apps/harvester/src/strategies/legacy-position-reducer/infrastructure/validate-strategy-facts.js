import { createLegacyPositionReducerAccountingError } from "../domain/accounting-error.js"
import {
  isLegacyPositionReducerStopBlocker,
  validateLegacyPositionReducerStopRaised,
} from "../domain/stop-safety-blocker.js"
import {
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "../domain/transition-error.js"

export function validateLegacyPositionReducerStopRaisedFact({ canonicalData, operation } = {}) {
  const { producer, reason } = canonicalData
  const isLprReason = reason === "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION" ||
    reason === "RECOVERY_SELLER_UNEXPECTED_CONDITION"
  const isLprProducer = producer === "LEGACY_POSITION_REDUCER_STOP_WORKFLOW" ||
    producer === "RECOVERY_SELLER_STOP_WORKFLOW"
  if (!isLprReason && !isLprProducer) {return}

  if (operation === "append") {
    validateLegacyPositionReducerStopRaised({ producer,
reason })
    return
  }
  if (!isLegacyPositionReducerStopBlocker({ data: canonicalData })) {
    throw new LegacyPositionReducerTransitionError({
      message: "Persisted Legacy Position Reducer STOP blocker has ambiguous producer/reason ownership",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID,
      stage: "LPR_STOP_FACT_PROJECTION",
      operation: "validateLegacyPositionReducerStopRaisedFact",
      context: { producer: producer ?? null,
reason },
    })
  }
}

export function rejectLegacyPositionReducerHistoricalMixedSellAppend({ factType, operation } = {}) {
  if (factType !== "RECOVERY_SELLER_MIXED_SELL_RECONCILED" || operation !== "append") {return}
  throw createLegacyPositionReducerAccountingError({
    reason: "RECONCILIATION_INVALID",
    message: "Historical LPR reconciliation fact identifiers are read-only; new writes must use the canonical Legacy Position Reducer fact type",
    context: { factType,
operation },
  })
}
