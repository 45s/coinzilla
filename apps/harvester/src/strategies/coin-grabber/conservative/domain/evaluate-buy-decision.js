import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
} from "@coinzilla/utils"
import { calculateInitialBuyPrice } from "../../../../shared/domain/initial-buy-price.js"
import { hasActivePosition } from "./state-predicates.js"
import { calculateSellFeeRate } from "./sell-fee-rate.js"

function getBuyFilterReason({
  quantityMeetsMinimum,
  notionalMeetsMinimum,
  quantityWithinMaximum,
  notionalWithinMaximum,
  buyPrice,
  minPrice,
}) {
  if (!quantityMeetsMinimum) {return "MIN_QUANTITY"}
  if (!notionalMeetsMinimum) {return "MIN_NOTIONAL"}
  if (!quantityWithinMaximum) {return "MAX_QUANTITY"}
  if (!notionalWithinMaximum) {return "MAX_NOTIONAL"}
  if (minPrice && compareDecimal({ left: buyPrice,
right: minPrice }) < 0) {
    return "MIN_PRICE"
  }
  return "MAX_PRICE"
}

function createBuyFilterDisposition({ context, buyPrice, buyQuantity, buyNotional, reason }) {
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_BUY",
    reason,
    price: buyPrice,
    quantity: buyQuantity,
    notional: buyNotional,
    minimumQuantity: context.minQuantity,
    minimumNotional: context.minNotional,
    ...(context.maxQuantity ? { maximumQuantity: context.maxQuantity } : {}),
    ...(context.maxNotional ? { maximumNotional: context.maxNotional } : {}),
    ...(context.minPrice ? { minimumPrice: context.minPrice } : {}),
    ...(context.maxPrice ? { maximumPrice: context.maxPrice } : {}),
  })
}

function calculateStandingBuyPrice({ context, accounting, lastBuyPrice }) {
  if (hasActivePosition({ activeQuantity: accounting.activeQuantity }) && lastBuyPrice === undefined) {
    throw new Error("Conservative active Position requires the reconciled completed-BUY VWAP before placing the next standing BUY")
  }
  const referencePrice = lastBuyPrice ?? context.marketPrice.price
  assertDecimalString({ value: referencePrice,
field: "lastBuyPrice" })
  return calculateInitialBuyPrice({
    lastTradePrice: referencePrice,
    priceStepPercent: String(context.pairConfig.priceStepPercent),
    priceTickSize: context.priceTickSize,
  }).price
}

function evaluateBuyOrderLimits({ context, accounting, buyPrice, buyQuantity, buyNotional, buyQuoteCommitment, investmentLimit }) {
  const quantityMeetsMinimum = compareDecimal({ left: buyQuantity,
right: context.minQuantity }) >= 0
  const notionalMeetsMinimum = compareDecimal({ left: buyNotional,
right: context.minNotional }) >= 0
  const quantityWithinMaximum = !context.maxQuantity ||
    compareDecimal({ left: buyQuantity,
right: context.maxQuantity }) <= 0
  const notionalWithinMaximum = !context.maxNotional ||
    compareDecimal({ left: buyNotional,
right: context.maxNotional }) <= 0
  const priceWithinFilters =
    (!context.minPrice || compareDecimal({ left: buyPrice,
right: context.minPrice }) >= 0) &&
    (!context.maxPrice || compareDecimal({ left: buyPrice,
right: context.maxPrice }) <= 0)
  const withinInvestmentLimit = investmentLimit === undefined || compareDecimal({
    left: addDecimal({ left: accounting.outstandingRecovery,
right: buyQuoteCommitment }),
    right: investmentLimit,
  }) <= 0
  return {
    quantityMeetsMinimum,
    notionalMeetsMinimum,
    quantityWithinMaximum,
    notionalWithinMaximum,
    priceWithinFilters,
    withinInvestmentLimit,
  }
}

function createStandingBuyCandidate({
  context,
  accounting,
  lastBuyPrice,
}) {
  const buyPrice = calculateStandingBuyPrice({
    context,
    accounting,
    lastBuyPrice,
  })
  const buyQuantity = roundDecimalToIncrement({
    value: String(context.pairConfig.orderQuantity),
    increment: context.quantityStepSize,
    direction: "down",
  })
  const buyNotional = compareDecimal({
    left: buyQuantity,
    right: "0",
  }) > 0
    ? multiplyDecimal({
      left: buyPrice,
      right: buyQuantity,
    })
    : "0"
  const { feeRate: quoteFeeRate } = calculateSellFeeRate({
    fees: context.pairConfig.fees,
    orderType: context.marketMetadata.orderType,
  })
  const buyQuoteCommitment = addDecimal({
    left: buyNotional,
    right: multiplyDecimal({
      left: buyNotional,
      right: quoteFeeRate,
    }),
  })
  return {
    buyPrice,
    buyQuantity,
    buyNotional,
    quoteFeeRate,
    buyQuoteCommitment,
    investmentLimit: String(context.pairConfig.investmentLimit),
  }
}

function canPlaceStandingBuy({
  context,
  accounting,
  inventoryDisposition,
}) {
  const recoveryCycleUnresolved =
    hasActivePosition({ activeQuantity: accounting.activeQuantity }) ||
    compareDecimal({
      left: accounting.positionSpent,
      right: "0",
    }) > 0 ||
    compareDecimal({
      left: accounting.ledger.netSellProceeds,
      right: "0",
    }) > 0
  return !context.hasActiveBuy &&
    !context.hasActiveSell &&
    !context.hasUnacknowledgedRecoverySell &&
    !recoveryCycleUnresolved &&
    inventoryDisposition?.status !== "PRICE_FILTER_BLOCKED"
}

function createStandingBuyDecisionFromCandidate({
  context,
  accounting,
  candidate,
}) {
  const limits = evaluateBuyOrderLimits({
    context,
    accounting,
    buyPrice: candidate.buyPrice,
    buyQuantity: candidate.buyQuantity,
    buyNotional: candidate.buyNotional,
    buyQuoteCommitment: candidate.buyQuoteCommitment,
    investmentLimit: candidate.investmentLimit,
  })
  if (!limits.quantityMeetsMinimum || !limits.notionalMeetsMinimum ||
      !limits.quantityWithinMaximum || !limits.notionalWithinMaximum ||
      !limits.priceWithinFilters) {
    const reason = getBuyFilterReason({
      quantityMeetsMinimum: limits.quantityMeetsMinimum,
      notionalMeetsMinimum: limits.notionalMeetsMinimum,
      quantityWithinMaximum: limits.quantityWithinMaximum,
      notionalWithinMaximum: limits.notionalWithinMaximum,
      buyPrice: candidate.buyPrice,
      minPrice: context.minPrice,
    })
    return {
      buyDisposition: createBuyFilterDisposition({
        context,
        buyPrice: candidate.buyPrice,
        buyQuantity: candidate.buyQuantity,
        buyNotional: candidate.buyNotional,
        reason,
      }),
    }
  }
  if (!limits.withinInvestmentLimit) {
    return {
      buyDisposition: Object.freeze({
        status: "INVESTMENT_LIMIT_BLOCKED",
        reason: "INVESTMENT_LIMIT_REACHED",
        price: candidate.buyPrice,
        quantity: candidate.buyQuantity,
        notional: candidate.buyNotional,
        outstandingRecovery: accounting.outstandingRecovery,
        investmentLimit: candidate.investmentLimit,
      }),
    }
  }
  return {
    action: Object.freeze({
      side: "BUY",
      type: context.marketMetadata.orderType,
      price: candidate.buyPrice,
      quantity: candidate.buyQuantity,
      quoteFeeRate: candidate.quoteFeeRate,
      reason: accounting.position ? "NEXT_STANDING_BUY" : "INITIAL_BUY",
    }),
  }
}

export function createStandingBuyDecision({
  context,
  accounting,
  inventoryDisposition,
  lastBuyPrice,
}) {
  if (!canPlaceStandingBuy({
    context,
    accounting,
    inventoryDisposition,
  })) {
    return {}
  }
  const candidate = createStandingBuyCandidate({
    context,
    accounting,
    lastBuyPrice,
  })
  if (compareDecimal({
    left: candidate.buyQuantity,
    right: "0",
  }) <= 0) {
    return {
      buyDisposition: Object.freeze({
        status: "EXCHANGE_CONSTRAINED_BUY",
        reason: "QUANTITY_INCREMENT",
        configuredQuantity: String(context.pairConfig.orderQuantity),
        quantityStepSize: context.quantityStepSize,
      }),
    }
  }
  return createStandingBuyDecisionFromCandidate({
    context,
    accounting,
    candidate,
  })
}

/**
 * Evaluate the broker-independent Conservative (Free-Roll) policy.
 *
 * A recovery cycle may produce recovery SELL intents, but no new standing BUY
 * is eligible until the Position and RecoveryLedger cycle basis are reset.
 */
