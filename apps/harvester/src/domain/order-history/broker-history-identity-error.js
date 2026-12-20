import { SystemCustomError } from "@coinzilla/utils"

export class BrokerHistoryIdentityError extends SystemCustomError {
  constructor({ entity, symbol, recordId, cause } = {}) {
    super(`Broker ${entity} provider identity conflicts for ${symbol}:${recordId}`, {
      cause,
      code: "HARVESTER_BROKER_HISTORY_IDENTITY_CONFLICT",
      context: { entity, symbol, recordId },
      retryable: false,
    })
  }
}
