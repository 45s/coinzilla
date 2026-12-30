import { maxDecimal } from "@coinzilla/utils"
import { normalizeFeeConfiguration } from "../../../../shared/domain/financial-configuration.js"

/**
 * Resolve the conservative fee reserve for Aggressive's ordinary LIMIT orders.
 * Strategy policy remains local: both BUY and SELL plans reserve the higher
 * configured maker/taker rate because maker execution is not guaranteed.
 */
export function resolveAggressiveFeeRate({ fees } = {}) {
  const normalizedFees = normalizeFeeConfiguration(fees)
  return maxDecimal({
    left: normalizedFees.makerRate,
    right: normalizedFees.takerRate,
  })
}
