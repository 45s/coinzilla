import { SystemCustomError } from "@coinzilla/utils"
import { BROKER_ERROR_CODES } from "../../../../../broker/broker-contract.js"

/**
 * The provider adapter could not resolve an authoritative current order-price interval.
 */
export class BinanceSpotOrderPriceBoundsResolutionError extends SystemCustomError {
  constructor({ symbol, side, cause } = {}) {
    const causeCode = typeof cause?.code === "string" ||
      (typeof cause?.code === "number" && Number.isFinite(cause.code))
      ? cause.code
      : null
    super(
      `Order price bounds could not be authoritatively resolved for ${symbol ?? "unknown market"} ${side ?? "unknown side"}`,
      {
        code: BROKER_ERROR_CODES.ORDER_PRICE_BOUNDS_UNAVAILABLE,
        cause,
        context: {
          symbol: typeof symbol === "string" ? symbol : null,
          side: side === "BUY" || side === "SELL" ? side : null,
          causeName: typeof cause?.name === "string" ? cause.name : null,
          causeCode,
        },
      },
    )
  }
}
