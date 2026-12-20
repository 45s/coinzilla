import { SystemCustomError } from "@coinzilla/utils"

export class BrokerHistoryIdentityError extends SystemCustomError {
  constructor({ entity, symbol, recordId, field = null, cause } = {}) {
    super(`Broker ${entity} history provider identity conflicts for ${symbol}:${recordId}`, {
      cause,
      code: "HARVESTER_BROKER_HISTORY_IDENTITY_CONFLICT",
      context: {
        entity,
        symbol,
        recordId,
        field,
      },
      retryable: false,
    })
  }
}
