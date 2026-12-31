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
 * Derive runtime scenario expectations from the test-owned fixture input.
 * No operator market selection, quantity, fee or basis enters this oracle.
 */
function calculateExpectedBuyPrice({ input }) {
  const buyPriceFactor = subtractDecimal({
    left: "1",
    right: percentageToRate({
      percent: String(input.priceStepPercent),
    }),
  })
  return roundDecimalToIncrement({
    value: multiplyDecimal({
      left: String(input.initialBuyPrice),
      right: buyPriceFactor,
    }),
    increment: String(input.priceIncrement),
    direction: "down",
  })
}

function resolveExpectedCommissionAsset({ input, hasCommission }) {
  if (!hasCommission) {
    return null
  }
  if (input.buyCommissionAsset === "QUOTE") {
    return input.quoteAssetCode
  }
  return input.baseAssetCode
}

function calculateExpectedBuyCommission({ input, grossQuantity }) {
  const expectedBuyPrice = calculateExpectedBuyPrice({ input })
  const quoteQuantity = multiplyDecimal({
    left: grossQuantity,
    right: expectedBuyPrice,
  })
  const commissionRate = input.buyCommissionRate
  const commissionBasis = input.buyCommissionAsset === "QUOTE"
    ? quoteQuantity
    : grossQuantity
  const commissionAmount = multiplyDecimal({
    left: commissionBasis,
    right: commissionRate,
  })
  const hasCommission = compareDecimal({
    left: commissionAmount,
    right: "0",
  }) > 0
  return Object.freeze({
    amount: commissionAmount,
    asset: resolveExpectedCommissionAsset({
      input,
      hasCommission,
    }),
  })
}

function calculateLegacyCostBasis({ input, legacyQuantity }) {
  const legacyAverageCost = divideDecimal({
    left: String(input.legacyInvested),
    right: String(input.legacyQuantity),
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  return multiplyDecimal({
    left: legacyAverageCost,
    right: legacyQuantity,
  })
}

function calculateRequiredQuoteProceeds({
  input,
  recoveryQuantity,
  sellQuantity,
  recoveryCostBasis,
  legacyCostBasis,
}) {
  const minProfit = String(input.minProfit)
  const recoveryRequiredProceeds = divideDecimal({
    left: multiplyDecimal({
      left: addDecimal({
        left: recoveryCostBasis,
        right: minProfit,
      }),
      right: sellQuantity,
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

function calculateExpectedSellFeeRate({ input }) {
  const { makerRate, takerRate } = input
  return compareDecimal({
    left: makerRate,
    right: "0",
  }) === 0
    ? makerRate
    : maxDecimal({
      left: makerRate,
      right: takerRate,
    })
}

function calculateExpectedSellPrice({
  input,
  recoveryQuantity,
  sellQuantity,
  recoveryCostBasis,
  legacyQuantity,
}) {
  const legacyCostBasis = calculateLegacyCostBasis({
    input,
    legacyQuantity,
  })
  const requiredQuoteProceeds = calculateRequiredQuoteProceeds({
    input,
    recoveryQuantity,
    sellQuantity,
    recoveryCostBasis,
    legacyCostBasis,
  })
  const quoteFeeRate = calculateExpectedSellFeeRate({ input })
  const grossQuoteProceeds = divideDecimal({
    left: requiredQuoteProceeds,
    right: subtractDecimal({
      left: "1",
      right: quoteFeeRate,
    }),
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
  })
  return roundDecimalToIncrement({
    value: divideDecimal({
      left: grossQuoteProceeds,
      right: sellQuantity,
      scale: DEFAULT_DECIMAL_DIVISION_SCALE,
      rounding: DECIMAL_ROUNDING_MODES.AWAY_FROM_ZERO,
    }),
    increment: String(input.priceIncrement),
    direction: "up",
  })
}

function calculateExpectedSellQuantity({ input, grossQuantity, commissionAmount }) {
  const recoveryQuantity = input.buyCommissionAsset === "BASE"
    ? subtractDecimal({
        left: grossQuantity,
        right: commissionAmount,
      })
    : grossQuantity
  const legacyQuantity = compareDecimal({
    left: String(input.legacyQuantity),
    right: String(input.sellQuantity),
  }) < 0
    ? String(input.legacyQuantity)
    : String(input.sellQuantity)
  return roundDecimalToIncrement({
    value: addDecimal({
      left: recoveryQuantity,
      right: legacyQuantity,
    }),
    increment: String(input.quantityIncrement),
    direction: "up",
  })
}

/**
 * Derive runtime scenario expectations from test-owned fixture input.
 * No operator market selection, quantity, fee or basis enters this oracle.
 */
export function createRuntimeFixtureExpectations({ input }) {
  const grossQuantity = roundDecimalToIncrement({
    value: String(input.orderQuantity),
    increment: String(input.quantityIncrement),
    direction: "down",
  })
  const expectedBuyPrice = calculateExpectedBuyPrice({ input })
  const commission = calculateExpectedBuyCommission({
    input,
    grossQuantity,
  })
  const recoveryQuantity = input.buyCommissionAsset === "BASE"
    ? subtractDecimal({
        left: grossQuantity,
        right: commission.amount,
      })
    : grossQuantity
  const legacyQuantity = compareDecimal({
    left: String(input.legacyQuantity),
    right: String(input.sellQuantity),
  }) < 0
    ? String(input.legacyQuantity)
    : String(input.sellQuantity)
  const sellQuantity = calculateExpectedSellQuantity({
    input,
    grossQuantity,
    commissionAmount: commission.amount,
  })
  const recoveryCostBasis = addDecimal({
    left: multiplyDecimal({
      left: grossQuantity,
      right: expectedBuyPrice,
    }),
    right: input.buyCommissionAsset === "QUOTE" ? commission.amount : "0",
  })
  const minimumSellPrice = calculateExpectedSellPrice({
    input,
    recoveryQuantity,
    sellQuantity,
    recoveryCostBasis,
    legacyQuantity,
  })
  return Object.freeze({
    buyPrice: expectedBuyPrice,
    buyFill: Object.freeze({
      grossQuantity,
      commissionAmount: commission.amount,
      commissionAsset: commission.asset,
    }),
    sellQuantity,
    minimumSellPrice,
  })
}
