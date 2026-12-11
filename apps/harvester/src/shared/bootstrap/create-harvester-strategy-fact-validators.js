import { validateLegacyPositionReducerMixedSellReconciledFact } from "../../strategies/legacy-position-reducer/index.js"

export function createHarvesterStrategyFactValidators() {
  return Object.freeze({
    LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
    // Historical fact type remains readable only at this persistence compatibility boundary.
    RECOVERY_SELLER_MIXED_SELL_RECONCILED: validateLegacyPositionReducerMixedSellReconciledFact,
  })
}
