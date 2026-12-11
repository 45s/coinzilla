import { isLegacyPositionReducerStrategyId } from "../../../shared/domain/strategy-ids.js"

/** The LPR strategy permits canonical reconciliation before an UNKNOWN recovery SELL is canceled. */
export function canReconcileLegacyPositionReducerUnknownSell({ strategyId, order } = {}) {
  return isLegacyPositionReducerStrategyId(strategyId) && order?.side === "SELL"
}
