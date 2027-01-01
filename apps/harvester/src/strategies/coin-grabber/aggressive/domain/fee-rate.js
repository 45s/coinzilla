import { maxDecimal } from "@coinzilla/utils"
import { normalizeFeeConfiguration } from "../../../../shared/domain/financial-configuration.js"

export const AGGRESSIVE_ORDER_TYPES = Object.freeze({
  LIMIT: "LIMIT",
  LIMIT_MAKER: "LIMIT_MAKER",
})

/**
 * Resolve fees using the order type that the strategy will actually submit.
 * Maker-only orders reserve maker fees; ordinary LIMIT orders conservatively
 * reserve the higher maker/taker rate because they may execute as taker.
 */
export function resolveAggressiveFeeRate({
  fees,
  orderType = AGGRESSIVE_ORDER_TYPES.LIMIT,
} = {}) {
  const normalizedFees = normalizeFeeConfiguration(fees)
  if (orderType === AGGRESSIVE_ORDER_TYPES.LIMIT_MAKER) {
    return normalizedFees.makerRate
  }
  return maxDecimal({
    left: normalizedFees.makerRate,
    right: normalizedFees.takerRate,
  })
}
