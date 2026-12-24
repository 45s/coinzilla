import {
  DECIMAL_ROUNDING_MODES,
  DEFAULT_DECIMAL_DIVISION_SCALE,
  addDecimal,
  compareDecimal,
  divideDecimal,
  maxDecimal,
  multiplyDecimal,
  percentageToRate,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"

/**
 * Independent scenario oracle for the configured recovery + legacy SELL.
 * This intentionally does not call the production LPR planner.
 */
function calculateLegacyCostBasis({ pairConfig, legacyQuantity }) {
  const legacyAverageCost = divideDecimal({
    left: String(pairConfig.legacyPosition.invested),
    right: String(pairConfig.legacyPosition.quantity),
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  return multiplyDecimal({
    left: legacyAverageCost,
    right: legacyQuantity,
  })
}

function calculateRequiredProceeds({
  recoveryQuantity,
  totalSellQuantity,
  recoveryCostBasis,
  legacyCostBasis,
  minProfit,
}) {
  const recoveryRequiredProceeds = divideDecimal({
    left: multiplyDecimal({
      left: addDecimal({
        left: recoveryCostBasis,
        right: minProfit,
      }),
      right: totalSellQuantity,
    }),
    right: recoveryQuantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  const combinedRequiredProceeds = addDecimal({
    left: addDecimal({
      left: recoveryCostBasis,
      right: legacyCostBasis,
    }),
    right: minProfit,
  })
  return maxDecimal({
    left: recoveryRequiredProceeds,
    right: combinedRequiredProceeds,
  })
}

/**
 * Independent scenario oracle for the configured recovery + legacy SELL.
 * This intentionally does not call the production LPR planner.
 */
export function calculateSimpleCycleSellOracle({
  pairConfig,
  initialBuyPrice,
  priceTickSize,
  recoveryQuantity = String(pairConfig.orderQuantity),
}) {
  const normalizedRecoveryQuantity = String(recoveryQuantity)
  const legacyRemainingQuantity = String(pairConfig.legacyPosition.quantity)
  const configuredLegacyQuantity = String(pairConfig.sellQuantity)
  const legacyQuantity = compareDecimal({
    left: legacyRemainingQuantity,
    right: configuredLegacyQuantity,
  }) < 0
    ? legacyRemainingQuantity
    : configuredLegacyQuantity
  const totalSellQuantity = addDecimal({
    left: normalizedRecoveryQuantity,
    right: legacyQuantity,
  })
  const recoveryCostBasis = multiplyDecimal({
    left: normalizedRecoveryQuantity,
    right: initialBuyPrice,
  })
  const legacyCostBasis = calculateLegacyCostBasis({
    pairConfig,
    legacyQuantity,
  })
  const requiredProceeds = calculateRequiredProceeds({
    recoveryQuantity: normalizedRecoveryQuantity,
    totalSellQuantity,
    recoveryCostBasis,
    legacyCostBasis,
    minProfit: String(pairConfig.minProfit),
  })
  const minimumPrice = roundDecimalToIncrement({
    value: divideDecimal({
      left: requiredProceeds,
      right: totalSellQuantity,
      scale: DEFAULT_DECIMAL_DIVISION_SCALE,
      rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
    }),
    increment: priceTickSize,
    direction: "up",
  })
  return Object.freeze({
    recoveryQuantity: normalizedRecoveryQuantity,
    legacyQuantity,
    totalSellQuantity,
    recoveryCostBasis,
    legacyCostBasis,
    requiredProceeds,
    minimumPrice,
  })
}

function calculateInitialBuyLimitPrice({ pairConfig, marketPrice, priceTickSize }) {
  const priceStepRate = percentageToRate({
    percent: String(pairConfig.priceStepPercent),
  })
  const buyPriceFactor = subtractDecimal({
    left: "1",
    right: priceStepRate,
  })
  return roundDecimalToIncrement({
    value: multiplyDecimal({
      left: marketPrice,
      right: buyPriceFactor,
    }),
    increment: priceTickSize,
    direction: "down",
  })
}

export function createSimpleCycleScenarioInput({
  pairConfig,
  priceTickSize,
  quantityStepSize,
}) {
  const initialBuyPrice = "0.5"
  const recoveryBuyPrice = calculateInitialBuyLimitPrice({
    pairConfig,
    marketPrice: initialBuyPrice,
    priceTickSize,
  })
  const recoveryQuantity = roundDecimalToIncrement({
    value: String(pairConfig.orderQuantity),
    increment: quantityStepSize,
    direction: "down",
  })
  const oracle = calculateSimpleCycleSellOracle({
    pairConfig,
    initialBuyPrice: recoveryBuyPrice,
    priceTickSize,
    recoveryQuantity,
  })
  const sellMarketPrice = subtractDecimal({
    left: oracle.minimumPrice,
    right: priceTickSize,
  })
  if (compareDecimal({
    left: sellMarketPrice,
    right: "0",
  }) <= 0) {
    throw new RangeError("The configured simple-cycle SELL floor must exceed one market price tick.")
  }
  const sellExecutionPrice = roundDecimalToIncrement({
    value: multiplyDecimal({
      left: oracle.minimumPrice,
      right: "1.2",
    }),
    increment: priceTickSize,
    direction: "up",
  })
  return Object.freeze({
    initialBuyPrice,
    sellMarketPrice,
    sellExecutionPrice,
  })
}
