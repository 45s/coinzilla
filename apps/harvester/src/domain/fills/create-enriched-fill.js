import { Fill } from "@coinzilla/entities"

/**
 * Attach the broker account scope to a canonical broker fill without changing
 * any immutable execution facts. The returned value is a plain projection
 * record consumed by the provider-neutral history repositories.
 */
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

  const enriched = new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: clientOrderId ?? fill.clientOrderId,
    providerInstanceId: providerIdentity?.providerInstanceId,
    providerType: providerIdentity?.providerType,
    accountId: providerIdentity?.accountId,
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
