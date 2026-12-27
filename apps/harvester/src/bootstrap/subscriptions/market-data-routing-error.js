import { ensure, SystemCustomError } from "@coinzilla/utils"

export const MARKET_DATA_ROUTING_ERROR_CODES = Object.freeze({
  BROKER_UNAVAILABLE: "HARVESTER_MARKET_DATA_BROKER_UNAVAILABLE",
  SOURCE_IDENTITY_MISMATCH: "HARVESTER_MARKET_DATA_SOURCE_IDENTITY_MISMATCH",
})

const ALLOWED_CODES = Object.values(MARKET_DATA_ROUTING_ERROR_CODES)

export class MarketDataRoutingError extends SystemCustomError {
  constructor({ code, message, symbol, context = {}, cause } = {}) {
    ensure.oneOf({
      value: code,
      values: ALLOWED_CODES,
      name: "code",
    })
    ensure.nonEmptyString({
      value: message,
      name: "message",
    })
    ensure.nonEmptyString({
      value: symbol,
      name: "symbol",
    })
    ensure.plainObject({
      value: context,
      name: "context",
    })
    super(message, {
      code,
      context: {
        symbol,
        ...context,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "MarketDataRoutingError"
  }
}
