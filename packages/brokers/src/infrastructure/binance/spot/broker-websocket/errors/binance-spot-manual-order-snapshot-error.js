import { SystemCustomError } from "@coinzilla/utils"

/**
 * A Binance manual-order response cannot safely support exact merge verification.
 */
export class BinanceSpotManualOrderSnapshotError extends SystemCustomError {
  constructor({ symbol, orderId, cause } = {}) {
    const causeMessage = typeof cause?.message === "string"
      ? cause.message
      : "The provider response did not satisfy the manual-order contract."
    const causeCode = typeof cause?.code === "string"
      || (typeof cause?.code === "number" && Number.isFinite(cause.code))
      ? cause.code
      : null
    super(
      `Binance manual-order snapshot could not be validated for ${symbol ?? "unknown symbol"}: ${causeMessage}`,
      {
        code: "BINANCE_SPOT_MANUAL_ORDER_SNAPSHOT_INVALID",
        cause,
        context: {
          symbol: typeof symbol === "string" ? symbol : null,
          orderId: typeof orderId === "string" || typeof orderId === "number" ? String(orderId) : null,
          causeName: typeof cause?.name === "string" ? cause.name : null,
          causeCode,
        },
      },
    )
  }
}
