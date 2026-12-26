import { RecoverySellCancellationError, RECOVERY_SELL_CANCELLATION_ERROR_CODES } from "../../../shared/domain/orders/recovery-sell-cancellation-error.js"
import { isLegacyPositionReducerStrategyId } from "../../../shared/domain/strategy-ids.js"
import { failureResult } from "../../../use-cases/recovery-failure.js"

export async function validateLegacyPositionReducerRecoverySellCancellationScope({
  context,
  symbol,
  strategyId,
  positionId,
  cycleId,
} = {}) {
  if (!isLegacyPositionReducerStrategyId(strategyId)) {
    return undefined
  }
  if (typeof positionId === "string" && positionId.trim() &&
      typeof cycleId === "string" && cycleId.trim()) {
    return undefined
  }
  const error = new RecoverySellCancellationError({
    message: "Legacy Position Reducer recovery SELL cancellation requires Position and cycle ownership",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.OWNERSHIP_UNAVAILABLE,
    symbol,
    stage: "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP",
    operation: "CANCEL_RECOVERY_SELLS",
    context: {
      strategyId,
      positionId: positionId ?? null,
      cycleId: cycleId ?? null,
    },
  })
  await context.pause({
    symbol,
    reason: "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP_UNAVAILABLE",
    error,
  })
  return failureResult({
    error,
    category: "OWNERSHIP_INTEGRITY",
    stage: "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP",
    retryable: false,
  })
}
