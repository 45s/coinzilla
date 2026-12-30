import {
  assertDecimalString,
  compareDecimal,
  maxDecimal
} from "@coinzilla/utils"

/**
 * Resolve the SELL fee reserve from the configured order type. LIMIT_MAKER
 * cannot execute as taker, so use the maker rate. Ordinary LIMIT orders may
 * execute in either role and reserve the higher configured rate.
 *
 * @param {{fees: {makerRate: string, takerRate: string}, orderType?: string}} input
 * @returns {{feeRate: string, reservedRate: string, reservedRole: string}}
 */
export function calculateSellFeeRate({
  fees,
  orderType
} = {}) {
  const {
    makerRate,
    takerRate
  } = fees ?? {}
  for (const [field, value] of Object.entries({
    makerRate,
    takerRate
  })) {
    assertDecimalString({
      value,
      field
    })
    if (compareDecimal({
      left: value,
      right: "0"
    }) < 0 ||
        compareDecimal({
          left: value,
          right: "1"
        }) >= 0) {
      throw new RangeError(`${field} must be a fractional fee rate from 0 inclusive to 1 exclusive`)
    }
  }
  const reservedRole = orderType === "LIMIT_MAKER" || compareDecimal({
    left: makerRate,
    right: takerRate,
  }) >= 0 ? "MAKER" : "TAKER"
  const reservedRate = reservedRole === "MAKER" ? makerRate : maxDecimal({
    left: makerRate,
    right: takerRate,
  })
  return Object.freeze({
    feeRate: reservedRate,
    reservedRate,
    reservedRole
  })
}
