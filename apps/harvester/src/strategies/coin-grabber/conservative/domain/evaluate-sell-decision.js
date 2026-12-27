import {
  compareDecimal,
  divideDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateRecoverySellPlan } from "./recovery-sell-plan.js"
import { calculateSellFeeRate } from "./sell-fee-rate.js"
import { hasOutstandingRecovery, hasSellableInventory } from "./state-predicates.js"

function calculateResidualSellPrice({ sellPlan, marketPrice, priceTickSize, minPrice }) {
  let residualPrice
  if (compareDecimal({ left: sellPlan.requiredNetProceeds,
right: "0" }) === 0) {
    residualPrice = roundDecimalToIncrement({
      value: marketPrice.price,
      increment: priceTickSize,
      direction: "up",
    })
  } else {
    residualPrice = sellPlan.price
  }
  if (minPrice && compareDecimal({ left: residualPrice,
right: minPrice }) < 0) {
    residualPrice = roundDecimalToIncrement({
      value: minPrice,
      increment: priceTickSize,
      direction: "up",
    })
  }
  return residualPrice
}

function evaluateSellQuantityLimits({
  sellPlan,
  residualPrice,
  quantityStepSize,
  minQuantity,
  minNotional,
  maxQuantity,
  maxNotional,
}) {
  let sellQuantity = sellPlan.quantity
  let quantityCapReason
  if (maxQuantity && compareDecimal({ left: sellQuantity,
right: maxQuantity }) > 0) {
    sellQuantity = roundDecimalToIncrement({
      value: maxQuantity,
      increment: quantityStepSize,
      direction: "down",
    })
    quantityCapReason = "MAX_QUANTITY"
  }
  if (maxNotional && compareDecimal({
    left: multiplyDecimal({ left: residualPrice,
right: sellQuantity }),
    right: maxNotional,
  }) > 0) {
    const maxNotionalQuantity = roundDecimalToIncrement({
      value: divideDecimal({
        left: maxNotional,
        right: residualPrice,
        scale: 36,
        rounding: "toward-zero",
      }),
      increment: quantityStepSize,
      direction: "down",
    })
    if (compareDecimal({ left: maxNotionalQuantity,
right: sellQuantity }) < 0) {
      sellQuantity = maxNotionalQuantity
      quantityCapReason = "MAX_NOTIONAL"
    }
  }
  const sellNotional = multiplyDecimal({
    left: residualPrice,
    right: sellQuantity,
  })
  const quantityMeetsMinimum = compareDecimal({ left: sellQuantity,
right: minQuantity }) >= 0
  const notionalMeetsMinimum = compareDecimal({ left: sellNotional,
right: minNotional }) >= 0
  return {
    sellQuantity,
    quantityCapReason,
    sellNotional,
    quantityMeetsMinimum,
    notionalMeetsMinimum,
  }
}

function createSellDustDisposition({ context, accounting, quantityLimits, residualPrice }) {
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: subtractDecimal({
      left: accounting.activeQuantity,
      right: accounting.keepQuantity,
    }),
    reason: quantityLimits.quantityCapReason ??
      (!quantityLimits.quantityMeetsMinimum ? "MIN_QUANTITY" : "MIN_NOTIONAL"),
    minimumQuantity: context.minQuantity,
    minimumNotional: context.minNotional,
    evaluatedQuantity: quantityLimits.sellQuantity,
    evaluatedNotional: quantityLimits.sellNotional,
    evaluatedPrice: residualPrice,
    ...(context.maxQuantity ? { maximumQuantity: context.maxQuantity } : {}),
    ...(context.maxNotional ? { maximumNotional: context.maxNotional } : {}),
  })
}

function createRecoverySellAction({ context, accounting, sellPlan, residualPrice, sellQuantity }) {
  return Object.freeze({
    side: "SELL",
    purpose: "RECOVERY_SELL",
    type: context.marketMetadata.orderType,
    price: residualPrice,
    quantity: sellQuantity,
    reason: hasOutstandingRecovery({
      positionSpent: accounting.positionSpent,
      netSellProceeds: accounting.ledger.netSellProceeds,
    })
      ? "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT"
      : "SELL_RESIDUAL_INVENTORY_ABOVE_KEEP_QUANTITY",
    requiredNetProceeds: sellPlan.requiredNetProceeds,
  })
}

function createRecoverySellPlanForPosition({ context, accounting }) {
  const { feeRate } = calculateSellFeeRate({
    makerPercent: String(context.pairConfig.makerPercent),
    takerPercent: String(context.pairConfig.takerPercent),
    orderType: context.marketMetadata.orderType,
  })
  return calculateRecoverySellPlan({
    activeQuantity: accounting.activeQuantity,
    keepQuantity: accounting.keepQuantity,
    positionSpent: accounting.positionSpent,
    saleProceeds: accounting.ledger.netSellProceeds,
    minProfit: String(context.pairConfig.minProfit),
    feeRate,
    priceTickSize: context.priceTickSize,
    quantityStepSize: context.quantityStepSize,
  })
}

function createQuantityIncrementDustDisposition({ context, quantity, evaluatedPrice, evaluatedNotional }) {
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason: "QUANTITY_INCREMENT",
    quantityStepSize: context.quantityStepSize,
    evaluatedQuantity: "0",
    evaluatedPrice,
    evaluatedNotional,
  })
}

function createMinimumQuantityDustDisposition({ context, quantity, evaluatedPrice, evaluatedNotional }) {
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason: "MIN_QUANTITY",
    minimumQuantity: context.minQuantity,
    evaluatedQuantity: quantity,
    evaluatedPrice,
    evaluatedNotional,
  })
}

function createMinimumNotionalDustDisposition({ context, quantity, evaluatedNotional, evaluatedPrice }) {
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason: "MIN_NOTIONAL",
    minimumQuantity: context.minQuantity,
    minimumNotional: context.minNotional,
    evaluatedQuantity: quantity,
    evaluatedNotional,
    evaluatedPrice,
  })
}

function resolveDustEvaluationPrice({
  context,
  marketPrice,
}) {
  let evaluatedPrice = roundDecimalToIncrement({
    value: marketPrice.price,
    increment: context.priceTickSize,
    direction: "up",
  })
  if (context.minPrice && compareDecimal({
    left: evaluatedPrice,
    right: context.minPrice,
  }) < 0) {
    evaluatedPrice = roundDecimalToIncrement({
      value: context.minPrice,
      increment: context.priceTickSize,
      direction: "up",
    })
  }
  return evaluatedPrice
}

function createUnfillableSellDisposition({
  context,
  accounting,
  marketPrice,
}) {
  const quantity = subtractDecimal({
    left: accounting.activeQuantity,
    right: accounting.keepQuantity,
  })
  const evaluatedPrice = resolveDustEvaluationPrice({
    context,
    marketPrice,
  })
  const evaluatedNotional = multiplyDecimal({
    left: evaluatedPrice,
    right: quantity,
  })
  if (compareDecimal({
    left: quantity,
    right: context.quantityStepSize,
  }) < 0) {
    return createQuantityIncrementDustDisposition({
      context,
      quantity,
      evaluatedPrice,
      evaluatedNotional,
    })
  }
  if (compareDecimal({
    left: quantity,
    right: context.minQuantity,
  }) < 0) {
    return createMinimumQuantityDustDisposition({
      context,
      quantity,
      evaluatedPrice,
      evaluatedNotional,
    })
  }
  if (compareDecimal({
    left: evaluatedNotional,
    right: context.minNotional,
  }) < 0) {
    return createMinimumNotionalDustDisposition({
      context,
      quantity,
      evaluatedNotional,
      evaluatedPrice,
    })
  }
  return createQuantityIncrementDustDisposition({
    context,
    quantity,
    evaluatedPrice,
    evaluatedNotional,
  })
}

function createPriceFilterBlockedDisposition({ context, accounting, residualPrice }) {
  const quantity = subtractDecimal({
    left: accounting.activeQuantity,
    right: accounting.keepQuantity,
  })
  return Object.freeze({
    status: "PRICE_FILTER_BLOCKED",
    quantity,
    reason: "MAX_PRICE",
    requiredPrice: residualPrice,
    maximumPrice: context.maxPrice,
    evaluatedPrice: residualPrice,
    evaluatedNotional: multiplyDecimal({
      left: residualPrice,
      right: quantity,
    }),
  })
}

function createRecoverySellDecisionFromPlan({
  context,
  accounting,
  sellPlan,
}) {
  const residualPrice = calculateResidualSellPrice({
    sellPlan,
    marketPrice: context.marketPrice,
    priceTickSize: context.priceTickSize,
    minPrice: context.minPrice,
  })
  if (context.maxPrice && compareDecimal({
    left: residualPrice,
    right: context.maxPrice,
  }) > 0) {
    return {
      inventoryDisposition: createPriceFilterBlockedDisposition({
        context,
        accounting,
        residualPrice,
      }),
    }
  }
  const quantityLimits = evaluateSellQuantityLimits({
    sellPlan,
    residualPrice,
    quantityStepSize: context.quantityStepSize,
    minQuantity: context.minQuantity,
    minNotional: context.minNotional,
    maxQuantity: context.maxQuantity,
    maxNotional: context.maxNotional,
  })
  if (quantityLimits.quantityMeetsMinimum && quantityLimits.notionalMeetsMinimum) {
    return {
      action: createRecoverySellAction({
        context,
        accounting,
        sellPlan,
        residualPrice,
        sellQuantity: quantityLimits.sellQuantity,
      }),
    }
  }
  return {
    inventoryDisposition: createSellDustDisposition({
      context,
      accounting,
      quantityLimits,
      residualPrice,
    }),
  }
}

export function createRecoverySellDecision({
  context,
  accounting,
}) {
  const sellableInventory = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: accounting.activeQuantity,
      right: accounting.keepQuantity,
    }),
  })
  if (compareDecimal({
    left: context.aggregateActiveSellQuantity,
    right: sellableInventory,
  }) > 0) {
    throw new Error("Aggregate active Conservative recovery SELL commitments exceed sellable Position inventory")
  }
  if (context.hasActiveSell || !hasSellableInventory({
    activeQuantity: accounting.activeQuantity,
    keepQuantity: accounting.keepQuantity,
  })) {
    return {}
  }
  const sellPlan = createRecoverySellPlanForPosition({
    context,
    accounting,
  })
  if (compareDecimal({
    left: sellPlan.quantity,
    right: "0",
  }) <= 0) {
    return {
      inventoryDisposition: createUnfillableSellDisposition({
        context,
        accounting,
        marketPrice: context.marketPrice,
      }),
    }
  }
  return createRecoverySellDecisionFromPlan({
    context,
    accounting,
    sellPlan,
  })
}

