import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  calculateFeeAdjustedSellQuantity,
  calculateMinimumSellPrice,
} from "../../../../domain/orders/sell-price.js"

function validateAggressiveSellPlanInput({
  remainingBaseQuantity,
  originalQuoteCost,
  confirmedNetSaleProceeds,
  minProfit,
  priceTickSize,
  quantityStepSize,
} = {}) {
  for (const [field, value] of Object.entries({
    remainingBaseQuantity,
    originalQuoteCost,
    confirmedNetSaleProceeds,
    minProfit,
    priceTickSize,
    quantityStepSize,
  })) {
    assertDecimalString({
      value,
      field,
    })
  }
  if (compareDecimal({
    left: remainingBaseQuantity,
    right: "0",
  }) <= 0 ||
    compareDecimal({
    left: originalQuoteCost,
    right: "0",
  }) <= 0 ||
    compareDecimal({
    left: confirmedNetSaleProceeds,
    right: "0",
  }) < 0 ||
    compareDecimal({
    left: minProfit,
    right: "0.01",
  }) < 0 ||
    compareDecimal({
    left: priceTickSize,
    right: "0",
  }) <= 0 ||
    compareDecimal({
    left: quantityStepSize,
    right: "0",
  }) <= 0) {
    throw new RangeError("Invalid Aggressive per-BUY SELL plan inputs")
  }
}

function calculateRequiredNetProceeds({
  originalQuoteCost,
  confirmedNetSaleProceeds,
  minProfit,
} = {}) {
  const targetNetProceeds = addDecimal({
    left: originalQuoteCost,
    right: minProfit,
  })
  return maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: targetNetProceeds,
      right: confirmedNetSaleProceeds,
    }),
  })
}

/**
 * Plan a SELL for one Aggressive BUY allocation. The target is the original
 * quote cost plus its minimum profit, less already confirmed net SELL
 * proceeds. Partial executions therefore do not restart the profit target.
 */
export function calculateAggressiveSellPlan({
  remainingBaseQuantity,
  originalQuoteCost,
  confirmedNetSaleProceeds,
  minProfit,
  feeRate,
  priceTickSize,
  quantityStepSize,
} = {}) {
  validateAggressiveSellPlanInput({
    remainingBaseQuantity,
    originalQuoteCost,
    confirmedNetSaleProceeds,
    minProfit,
    priceTickSize,
    quantityStepSize,
  })
  const quantity = calculateFeeAdjustedSellQuantity({
    activeQuantity: remainingBaseQuantity,
    keepQuantity: "0",
    feeRate,
    quantityStepSize,
  })
  const requiredNetProceeds = calculateRequiredNetProceeds({
    originalQuoteCost,
    confirmedNetSaleProceeds,
    minProfit,
  })
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0) {
    return Object.freeze({
      quantity: "0",
      price: null,
      requiredNetProceeds,
    })
  }
  if (compareDecimal({
    left: requiredNetProceeds,
    right: "0",
  }) === 0) {
    return Object.freeze({
      quantity,
      price: null,
      requiredNetProceeds,
    })
  }
  const price = calculateMinimumSellPrice({
    quantity,
    requiredNetProceeds,
    feeRate,
    priceTickSize,
  })
  return Object.freeze({
    quantity,
    price,
    requiredNetProceeds,
  })
}
