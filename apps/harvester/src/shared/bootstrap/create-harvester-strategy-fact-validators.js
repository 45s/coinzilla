import { validateLegacyPositionReducerMixedSellReconciledFact } from "../../strategies/legacy-position-reducer/index.js"
import {
  validateConservativeRecoveryCycleCompletedFact,
  validateConservativeRecoveryCycleNotCompletedFact,
} from "../../strategies/coin-grabber/conservative/index.js"

const STRATEGY_FACT_VALIDATORS = Object.freeze({
  RECOVERY_CYCLE_COMPLETED: validateConservativeRecoveryCycleCompletedFact,
  RECOVERY_CYCLE_NOT_COMPLETED: validateConservativeRecoveryCycleNotCompletedFact,
  LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
  // Historical fact type remains readable only at this persistence compatibility boundary.
  RECOVERY_SELLER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
})

export function createHarvesterStrategyFactValidators() {
  return Object.freeze({
    supports(factType) {
      return typeof STRATEGY_FACT_VALIDATORS[factType] === "function"
    },
    validate({ factType, canonicalData, factId, runtimeSessionId } = {}) {
      const validator = STRATEGY_FACT_VALIDATORS[factType]
      if (typeof validator !== "function") {
        throw new TypeError(`No owning strategy fact validator is registered for ${factType}`)
      }
      validator({
        factType,
        canonicalData,
        factId,
        runtimeSessionId,
      })
    },
  })
}
