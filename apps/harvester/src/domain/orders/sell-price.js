import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"

function validateFeeRate({ feeRate } = {}) {
  assertDecimalString({
    value: feeRate,
    field: "feeRate",
  })
  if (compareDecimal({
    left: feeRate,
    right: "0",
  }) < 0 ||
    compareDecimal({
      left: feeRate,
      right: "1",
    }) >= 0) {
    throw new RangeError("SELL feeRate must be in the range [0, 1)")
  }
}

function validateSellQuantityInputs({
  activeQuantity,
  keepQuantity,
  feeRate,
  quantityStepSize,
} = {}) {
  for (const [field, value] of Object.entries({
    activeQuantity,
    keepQuantity,
    quantityStepSize,
  })) {
    assertDecimalString({
      value,
      field,
    })
  }
  validateFeeRate({
    feeRate,
  })
  if (compareDecimal({
    left: activeQuantity,
    right: "0",
  }) < 0 ||
    compareDecimal({
      left: keepQuantity,
      right: "0",
    }) < 0 ||
    compareDecimal({
      left: quantityStepSize,
      right: "0",
    }) <= 0) {
    throw new RangeError("Invalid fee-adjusted SELL quantity inputs")
  }
}

function validateMinimumSellPriceInputs({
  quantity,
  requiredNetProceeds,
  feeRate,
  priceTickSize,
} = {}) {
  for (const [field, value] of Object.entries({
    quantity,
    requiredNetProceeds,
    priceTickSize,
  })) {
    assertDecimalString({
      value,
      field,
    })
  }
  validateFeeRate({
    feeRate,
  })
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0 ||
    compareDecimal({
    left: requiredNetProceeds,
    right: "0",
  }) <= 0 ||
    compareDecimal({
    left: priceTickSize,
    right: "0",
  }) <= 0) {
    throw new RangeError("Invalid minimum SELL price inputs")
  }
}

/**
 * Reserve for either a base-asset SELL fee or a quote-asset fee and round
 * executable quantity down to the exchange step. The actual fill commission
 * remains authoritative for accounting.
 */
export function calculateFeeAdjustedSellQuantity({
  activeQuantity,
  keepQuantity = "0",
  feeRate,
  quantityStepSize,
} = {}) {
  validateSellQuantityInputs({
    activeQuantity,
    keepQuantity,
    feeRate,
    quantityStepSize,
  })
  const sellableQuantity = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: activeQuantity,
      right: keepQuantity,
    }),
  })
  const quantityBeforeStep = divideDecimal({
    left: sellableQuantity,
    right: addDecimal({
      left: "1",
      right: feeRate,
    }),
    scale: 36,
    rounding: "toward-zero",
  })
  return roundDecimalToIncrement({
    value: quantityBeforeStep,
    increment: quantityStepSize,
    direction: "down",
  })
}

/**
 * Price a SELL so its fee-adjusted quote proceeds meet the required net
 * proceeds, rounding upward to the exchange price tick.
 */
export function calculateMinimumSellPrice({
  quantity,
  requiredNetProceeds,
  feeRate,
  priceTickSize,
} = {}) {
  validateMinimumSellPriceInputs({
    quantity,
    requiredNetProceeds,
    feeRate,
    priceTickSize,
  })
  const netSellRate = subtractDecimal({
    left: "1",
    right: feeRate,
  })
  const netQuotePerBase = multiplyDecimal({
    left: quantity,
    right: netSellRate,
  })
  const minimumPrice = divideDecimal({
    left: requiredNetProceeds,
    right: netQuotePerBase,
    scale: 36,
    rounding: "away-from-zero",
  })
  return roundDecimalToIncrement({
    value: minimumPrice,
    increment: priceTickSize,
    direction: "up",
  })
}
