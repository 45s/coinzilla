import { Fill } from "@coinzilla/entities"

/**
 * Attach the broker account scope to a canonical broker fill without changing
 * any immutable execution facts. The returned value is a plain projection
 * record consumed by the provider-neutral history repositories.
 */
function validateProviderIdentity(providerIdentity) {
  const fields = ["providerType", "providerInstanceId", "accountId"]
  for (const field of fields) {
    if (typeof providerIdentity?.[field] !== "string" || providerIdentity[field].trim() === "") {
      throw new TypeError(`createEnrichedFill requires provider identity ${field}`)
    }
  }
  return providerIdentity
}

export function createEnrichedFill({
  fill,
  providerIdentity,
  environment,
  clientOrderId,
} = {}) {
  if (!(fill instanceof Fill)) {
    throw new TypeError("createEnrichedFill requires a canonical Fill")
  }
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("createEnrichedFill requires a supported trading environment")
  }
  const identity = validateProviderIdentity(providerIdentity)
  for (const field of ["providerType", "providerInstanceId", "accountId"]) {
    if (fill[field] !== undefined && fill[field] !== identity[field]) {
      throw new TypeError(`Broker fill provider identity conflicts with the requested account scope: ${field}`)
    }
  }

  const enriched = new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: clientOrderId ?? fill.clientOrderId,
    providerInstanceId: identity.providerInstanceId,
    providerType: identity.providerType,
    accountId: identity.accountId,
    market: fill.market,
    side: fill.side,
    price: fill.price,
    quantity: fill.quantity,
    quoteQuantity: fill.quoteQuantity,
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    commissions: fill.commissions,
    commissionStatus: fill.commissionStatus,
  })

  return Object.freeze({
    ...enriched.value,
    environment,
  })
}
