import {
  DECIMAL_ROUNDING_MODES,
  DEFAULT_DECIMAL_DIVISION_SCALE,
  addDecimal,
  compareDecimal,
  divideDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"

/**
 * Independent scenario oracle for the configured recovery + legacy SELL.
 * This intentionally does not call the production LPR planner.
 */
export function calculateSimpleCycleSellOracle({
  pairConfig,
  initialBuyPrice,
  priceTickSize,
}) {
  const recoveryQuantity = String(pairConfig.orderQuantity)
  const legacyRemainingQuantity = String(pairConfig.legacyPosition.quantity)
  const configuredLegacyQuantity = String(pairConfig.sellQuantity)
  const legacyQuantity = compareDecimal({
    left: legacyRemainingQuantity,
    right: configuredLegacyQuantity,
  }) < 0
    ? legacyRemainingQuantity
    : configuredLegacyQuantity
  const totalSellQuantity = addDecimal({
    left: recoveryQuantity,
    right: legacyQuantity,
  })
  const recoveryCostBasis = multiplyDecimal({
    left: recoveryQuantity,
    right: initialBuyPrice,
  })
  const legacyAverageCost = divideDecimal({
    left: String(pairConfig.legacyPosition.invested),
    right: legacyRemainingQuantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  const legacyCostBasis = multiplyDecimal({
    left: legacyAverageCost,
    right: legacyQuantity,
  })
  const minProfit = String(pairConfig.minProfit)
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
  const requiredProceeds = maxDecimal({
    left: recoveryRequiredProceeds,
    right: combinedRequiredProceeds,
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
    recoveryQuantity,
    legacyQuantity,
    totalSellQuantity,
    recoveryCostBasis,
    legacyAverageCost,
    legacyCostBasis,
    recoveryRequiredProceeds,
    combinedRequiredProceeds,
    requiredProceeds,
    minimumPrice,
  })
}

export function createSimpleCycleScenarioInput({
  pairConfig,
  priceTickSize,
}) {
  const initialBuyPrice = "0.5"
  const oracle = calculateSimpleCycleSellOracle({
    pairConfig,
    initialBuyPrice,
    priceTickSize,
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
