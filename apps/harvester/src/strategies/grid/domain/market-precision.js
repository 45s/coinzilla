import {
  DECIMAL_ROUNDING_MODES,
  ensure,
  assertDecimalString,
  addDecimal,
  divideDecimal,
  multiplyDecimal,
  rescaleDecimal,
  subtractDecimal,
} from "@coinzilla/utils"

function asDecimalString({ value, field }) {
  assertDecimalString({
    value,
    field,
  })
  return value
}

/** Round a finite market value using exact shared decimal arithmetic. */
export function roundToMarketPrecision({ value, precision } = {}) {
  return rescaleDecimal({
    value: asDecimalString({
      value,
      field: "value",
    }),
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

/** Subtract a fee/commission and round the remaining market quantity exactly. */
export function subtractToMarketPrecision({ minuend, subtrahend, precision } = {}) {
  const difference = subtractDecimal({
    left: asDecimalString({
      value: minuend,
      field: "minuend",
    }),
    right: asDecimalString({
      value: subtrahend,
      field: "subtrahend",
    }),
  })
  return rescaleDecimal({
    value: difference,
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

/** Calculate a break-even value without intermediate binary floating-point multiplication. */
export function multiplyDivideToMarketPrecision({
  multiplicand,
  multiplier,
  divisor,
  precision,
} = {}) {
  const product = multiplyDecimal({
    left: asDecimalString({
      value: multiplicand,
      field: "multiplicand",
    }),
    right: asDecimalString({
      value: multiplier,
      field: "multiplier",
    }),
  })
  return divideDecimal({
    left: product,
    right: asDecimalString({
      value: divisor,
      field: "divisor",
    }),
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

/** Divide by the exact product of two market values and round once. */
export function divideByProductToMarketPrecision({
  dividend,
  firstDivisor,
  secondDivisor,
  precision,
} = {}) {
  const divisor = multiplyDecimal({
    left: asDecimalString({
      value: firstDivisor,
      field: "firstDivisor",
    }),
    right: asDecimalString({
      value: secondDivisor,
      field: "secondDivisor",
    }),
  })
  return divideDecimal({
    left: asDecimalString({
      value: dividend,
      field: "dividend",
    }),
    right: divisor,
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

/** Calculate an exact difference divided by a market level count. */
export function subtractDivideToMarketPrecision({
  minuend,
  subtrahend,
  divisor,
  precision,
} = {}) {
  const difference = subtractDecimal({
    left: asDecimalString({
      value: minuend,
      field: "minuend",
    }),
    right: asDecimalString({
      value: subtrahend,
      field: "subtrahend",
    }),
  })
  return divideDecimal({
    left: difference,
    right: asDecimalString({
      value: divisor,
      field: "divisor",
    }),
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}

/** Build a configured level from its base price and exact interval multiple. */
export function addMultiplyToMarketPrecision({
  base,
  increment,
  multiplier,
  precision,
} = {}) {
  const offset = multiplyDecimal({
    left: asDecimalString({
      value: increment,
      field: "increment",
    }),
    right: asDecimalString({
      value: multiplier,
      field: "multiplier",
    }),
  })
  const value = addDecimal({
    left: asDecimalString({
      value: base,
      field: "base",
    }),
    right: offset,
  })
  return rescaleDecimal({
    value,
    scale: precision,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  }))
}
