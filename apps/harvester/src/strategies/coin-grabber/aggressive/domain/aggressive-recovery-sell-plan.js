import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  calculateFeeAdjustedSellQuantity,
  calculateMinimumSellPrice,
} from "../../../../domain/orders/sell-price.js"

function validateAggressiveRecoverySellPlanInput(values) {
  for (const [field, value] of Object.entries(values)) {
    assertDecimalString({
      value,
      field,
    })
  }
  if (
    compareDecimal({
      left: values.activeBaseQuantity,
      right: "0",
    }) <= 0 ||
    compareDecimal({
      left: values.marketPrice,
      right: "0",
    }) <= 0 ||
    compareDecimal({
      left: values.activeOriginalBuyCostBasis,
      right: "0",
    }) <= 0 ||
    compareDecimal({
      left: values.activeConfirmedNetSaleProceeds,
      right: "0",
    }) < 0 ||
    compareDecimal({
      left: values.keepQuantity,
      right: "0",
    }) < 0 ||
    compareDecimal({
      left: values.minProfit,
      right: "0.01",
    }) < 0 ||
    compareDecimal({
      left: values.feeRate,
      right: "0",
    }) < 0 ||
    compareDecimal({
      left: values.feeRate,
      right: "1",
    }) >= 0 ||
    compareDecimal({
      left: values.priceTickSize,
      right: "0",
    }) <= 0 ||
    compareDecimal({
      left: values.quantityStepSize,
      right: "0",
    }) <= 0
  ) {
    throw new RangeError("Invalid Aggressive consolidated recovery SELL plan inputs")
  }
}

function calculateRequiredRecoveryNetProceeds({
  activeOriginalBuyCostBasis,
  activeConfirmedNetSaleProceeds,
  minProfit,
} = {}) {
  const targetNetProceeds = addDecimal({
    left: activeOriginalBuyCostBasis,
    right: minProfit,
  })
  return maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: targetNetProceeds,
      right: activeConfirmedNetSaleProceeds,
    }),
  })
}

function calculateAggressiveRecoverySellPrice({
  quantity,
  requiredNetProceeds,
  marketPrice,
  feeRate,
  priceTickSize,
} = {}) {
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0) {
    return null
  }
  if (compareDecimal({
    left: requiredNetProceeds,
    right: "0",
  }) === 0) {
    return roundDecimalToIncrement({
      value: marketPrice,
      increment: priceTickSize,
      direction: "up",
    })
  }
  return calculateMinimumSellPrice({
    quantity,
    requiredNetProceeds,
    feeRate,
    priceTickSize,
  })
}

/**
 * Plan one consolidated recovery SELL from currently active BUY lots only.
 * Fully liquidated historical lots are excluded; partial-sale proceeds from
 * each still-active lot remain credited against that lot's original cost.
 */
export function calculateAggressiveRecoverySellPlan({
  activeBaseQuantity,
  marketPrice,
  activeOriginalBuyCostBasis,
  activeConfirmedNetSaleProceeds,
  keepQuantity = "0",
  minProfit,
  feeRate,
  priceTickSize,
  quantityStepSize,
} = {}) {
  const values = {
    activeBaseQuantity,
    marketPrice,
    activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds,
    keepQuantity,
    minProfit,
    feeRate,
    priceTickSize,
    quantityStepSize,
  }
  validateAggressiveRecoverySellPlanInput(values)
  const quantity = calculateFeeAdjustedSellQuantity({
    activeQuantity: activeBaseQuantity,
    keepQuantity,
    feeRate,
    quantityStepSize,
  })
  const requiredNetProceeds = calculateRequiredRecoveryNetProceeds({
    activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds,
    minProfit,
  })
  const price = calculateAggressiveRecoverySellPrice({
    quantity,
    requiredNetProceeds,
    marketPrice,
    feeRate,
    priceTickSize,
  })
  return Object.freeze({
    quantity,
    price,
    requiredNetProceeds,
  })
}
