import { DECIMAL_ROUNDING_MODES, divideDecimal } from "@coinzilla/utils"

export function assertCanonicalLegacyPositionReducerBuyFillQuantities({
  fill,
} = {}) {
  const quantity = fill.quantity?.amount
  const quoteQuantity = fill.quoteQuantity?.amount
  const hasCanonicalQuantities = typeof quantity === "string" &&
    typeof quoteQuantity === "string" &&
    fill.quantity.asset.id === fill.market.baseAsset.id &&
    fill.quoteQuantity.asset.id === fill.market.quoteAsset.id
  if (!hasCanonicalQuantities) {
    throw new TypeError("Legacy Position Reducer BUY execution requires canonical base and quote quantities")
  }
  return {
    quantity,
    quoteQuantity,
  }
}

export function isLegacyPositionReducerBuyExecutionIdentityCompatible({
  existing,
  identity,
} = {}) {
  if (!existing) {
    return true
  }
  return existing.marketId === identity.marketId &&
    existing.positionId === identity.positionId &&
    existing.baseAssetId === identity.baseAssetId &&
    existing.quoteAssetId === identity.quoteAssetId
}

export function calculateLegacyPositionReducerBuyExecutionVwap({
  execution,
} = {}) {
  if (!execution) {
    return undefined
  }
  return divideDecimal({
    left: execution.quoteQuantity,
    right: execution.quantity,
    scale: 18,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
}
