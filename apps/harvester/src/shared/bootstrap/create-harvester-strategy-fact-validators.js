import {
  isLegacyPositionReducerStopBlocker,
  validateLegacyPositionReducerStopRaised,
  validateLegacyPositionReducerMixedSellReconciledFact,
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  createLegacyPositionReducerAccountingError,
} from "../../strategies/legacy-position-reducer/index.js"
import {
  validateConservativeRecoveryCycleCompletedFact,
  validateConservativeRecoveryCycleNotCompletedFact,
} from "../../strategies/coin-grabber/conservative/index.js"

const STRATEGY_FACT_VALIDATORS = Object.freeze({
  RECOVERY_CYCLE_COMPLETED: validateConservativeRecoveryCycleCompletedFact,
  RECOVERY_CYCLE_NOT_COMPLETED: validateConservativeRecoveryCycleNotCompletedFact,
  LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
  RECOVERY_SELLER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
  SAFETY_BLOCKER_RAISED: validateLegacyPositionReducerStopRaisedFact,
})

function validateLegacyPositionReducerStopRaisedFact({ canonicalData,
  operation } = {}) {
  const { producer,
    reason } = canonicalData
  const lprReason = reason === "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION" ||
    reason === "RECOVERY_SELLER_UNEXPECTED_CONDITION"
  const lprProducer = producer === "LEGACY_POSITION_REDUCER_STOP_WORKFLOW" ||
    producer === "RECOVERY_SELLER_STOP_WORKFLOW"
  if (!lprReason && !lprProducer) {
    return
  }
  if (operation === "append") {
    validateLegacyPositionReducerStopRaised({ producer,
      reason })
    return
  }
  if (!isLegacyPositionReducerStopBlocker({ data: canonicalData })) {
    throw new LegacyPositionReducerTransitionError({ message: "Persisted Legacy Position Reducer STOP blocker has ambiguous producer/reason ownership", code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID, stage: "LPR_STOP_FACT_PROJECTION", operation: "validateLegacyPositionReducerStopRaisedFact", context: { producer: producer ?? null, reason } })
  }
}

export function createHarvesterStrategyFactValidators() {
  return Object.freeze({
    supports(factType) {
      return typeof STRATEGY_FACT_VALIDATORS[factType] === "function"
    },
    validate({ factType,
      canonicalData,
      factId,
      runtimeSessionId,
      operation = "read" } = {}) {
      if (factType === "RECOVERY_SELLER_MIXED_SELL_RECONCILED" && operation === "append") {
        throw createLegacyPositionReducerAccountingError({ reason: "RECONCILIATION_INVALID", message: "Historical LPR reconciliation fact identifiers are read-only; new writes must use the canonical Legacy Position Reducer fact type", context: { factType, operation } })
      }
      const validator = STRATEGY_FACT_VALIDATORS[factType]
      if (typeof validator !== "function") {
        throw new TypeError(`No owning strategy fact validator is registered for ${factType}`)
      }
      validator({
        factType,
        canonicalData,
        factId,
        runtimeSessionId,
        operation,
      })
    },
  })
}
