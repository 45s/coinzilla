import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { validateFillCommissions } from "../../../../domain/fills/validate-fill-commissions.js"

function assertCanonicalFillIdentity({ market, fill } = {}) {
  if (!market || !fill) {
    throw new TypeError("calculateRecoveryFillAccounting requires market and fill")
  }
  if (fill.market?.id !== market.id) {
    throw new TypeError("Fill market does not match recovery accounting market")
  }
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("Fill side must be BUY or SELL")
  }
}

function assertPositiveFillAmounts({ market, fill } = {}) {
  const { quantity, quoteQuantity } = fill
  assertDecimalString({
    value: quoteQuantity?.amount,
    field: "fill.quoteQuantity.amount",
  })
  assertDecimalString({
    value: quantity?.amount,
    field: "fill.quantity.amount",
  })
  if (quoteQuantity.asset?.id !== market.quoteAsset.id) {
    throw new TypeError("Fill quote quantity must use the market quote asset")
  }
  if (quantity.asset?.id !== market.baseAsset.id) {
    throw new TypeError("Fill quantity must use the market base asset")
  }
  if (compareDecimal({
    left: quoteQuantity.amount,
    right: "0",
  }) <= 0) {
    throw new RangeError("Fill quote quantity must be greater than zero")
  }
  if (compareDecimal({
    left: quantity.amount,
    right: "0",
  }) <= 0) {
    throw new RangeError("Fill base quantity must be greater than zero")
  }
  return {
    quantity,
    quoteQuantity,
  }
}

function calculateNetBaseQuantityDelta({ fill, quantity, baseCommission } = {}) {
  if (fill.side === "BUY") {
    return subtractDecimal({
      left: quantity.amount,
      right: baseCommission,
    })
  }
  return subtractDecimal({
    left: "0",
    right: addDecimal({
      left: quantity.amount,
      right: baseCommission,
    }),
  })
}

function createBuyRecoveryAccounting({
  quoteQuantity,
  quoteCommission,
  thirdAssetQuoteValue,
  netBaseQuantityDelta,
} = {}) {
  return Object.freeze({
    buyCost: addDecimal({
      left: quoteQuantity.amount,
      right: addDecimal({
        left: quoteCommission,
        right: thirdAssetQuoteValue,
      }),
    }),
    netSellProceeds: "0",
    netBaseQuantityDelta,
  })
}

function createSellRecoveryAccounting({
  quoteQuantity,
  quoteCommission,
  thirdAssetQuoteValue,
  netBaseQuantityDelta,
} = {}) {
  const netSellProceeds = subtractDecimal({
    left: quoteQuantity.amount,
    right: addDecimal({
      left: quoteCommission,
      right: thirdAssetQuoteValue,
    }),
  })
  if (compareDecimal({
    left: netSellProceeds,
    right: "0",
  }) < 0) {
    throw new RangeError("Quote commission exceeds SELL quote proceeds")
  }
  return Object.freeze({
    buyCost: "0",
    netSellProceeds,
    netBaseQuantityDelta,
  })
}

/**
 * Project one confirmed canonical fill into Conservative's pooled recovery
 * accounting. Base inventory and quote-currency recovery cash are projected
 * independently from the same fill and commission facts.
 *
 * @param {object} input
 * @param {object} input.market Canonical market.
 * @param {object} input.fill Canonical Fill.
 * @returns {{ buyCost: string, netSellProceeds: string, netBaseQuantityDelta: string }}
 */
export function calculateRecoveryFillAccounting({ market, fill } = {}) {
  assertCanonicalFillIdentity({
    market,
    fill,
  })
  const { quantity, quoteQuantity } = assertPositiveFillAmounts({
    market,
    fill,
  })
  const commissions = validateFillCommissions({
    market,
    fill,
  })
  const netBaseQuantityDelta = calculateNetBaseQuantityDelta({
    fill,
    quantity,
    baseCommission: commissions.baseCommission,
  })
  const accounting = {
    quoteQuantity,
    quoteCommission: commissions.quoteCommission,
    thirdAssetQuoteValue: commissions.thirdAssetQuoteValue,
    netBaseQuantityDelta,
  }
  return fill.side === "BUY"
    ? createBuyRecoveryAccounting(accounting)
    : createSellRecoveryAccounting(accounting)
}
