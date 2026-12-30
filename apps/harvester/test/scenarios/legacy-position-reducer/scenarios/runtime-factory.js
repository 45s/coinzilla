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
import tokenSpecifications from "../../../../token-specification.json" with { type: "json" }

export const RUNTIME_FIXTURE = Object.freeze({
  name: "Validated LPR runtime scenario fixture",
  inputSchema: Object.freeze({
    type: "object",
    required: [
      "marketPrice", "symbol", "baseAssetCode", "quoteAssetCode", "venue",
      "initialBuyPrice", "quoteBalanceFree", "baseBalanceFree", "priceIncrement", "quantityIncrement",
      "minQuantity", "minNotional", "investmentLimit", "orderQuantity", "sellQuantity",
      "keepQuantity", "minProfit", "priceStepPercent", "fees", "buyCommissionRate", "buyCommissionAsset",
      "pricePrecision", "quantityPrecision",
      "legacyInvested", "legacyQuantity", "enableVolatilityProtection", "externalOrdersPolicy",
      "conservativeBuyEnabled", "conservativeInvestment", "conservativeOrderQuantity",
      "conservativeMinProfit", "rejectSide", "rejectStrategyId",
      "dynamicPriceBoundsEnabled", "dynamicPriceMin", "dynamicPriceMax",
    ],
    additionalProperties: false,
properties: Object.freeze({
      marketPrice: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      symbol: Object.freeze({
        type: "string",
        pattern: "^[A-Z0-9]{3,20}$",
      }),
      baseAssetCode: Object.freeze({
        type: "string",
        pattern: "^[A-Z0-9]{2,10}$",
      }),
      quoteAssetCode: Object.freeze({
        type: "string",
        pattern: "^[A-Z0-9]{2,10}$",
      }),
      venue: Object.freeze({
        type: "string",
        pattern: "^[a-z0-9_-]{2,32}$",
      }),
      initialBuyPrice: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      quoteBalanceFree: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      baseBalanceFree: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
      }),
      priceIncrement: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      quantityIncrement: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      minQuantity: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      minNotional: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      investmentLimit: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      orderQuantity: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      sellQuantity: Object.freeze({
        type: "number",
      }),
      keepQuantity: Object.freeze({
        type: "number",
      }),
      minProfit: Object.freeze({
        type: "number",
      }),
      priceStepPercent: Object.freeze({
        type: "number",
      }),
      fees: Object.freeze({
        type: "object",
        required: ["makerRate", "takerRate"],
        additionalProperties: false,
        properties: Object.freeze({
          makerRate: Object.freeze({
            type: "string",
            pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
          }),
          takerRate: Object.freeze({
            type: "string",
            pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
          }),
        }),
      }),
      buyCommissionRate: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
      }),
      buyCommissionAsset: Object.freeze({
        type: "string",
        enum: ["BASE", "QUOTE"],
      }),
      pricePrecision: Object.freeze({
        type: "number",
      }),
      quantityPrecision: Object.freeze({
        type: "number",
      }),
      legacyInvested: Object.freeze({
        type: "number",
      }),
      legacyQuantity: Object.freeze({
        type: "number",
      }),
      enableVolatilityProtection: Object.freeze({
        type: "boolean",
      }),
      externalOrdersPolicy: Object.freeze({
        type: "string",
        pattern: "^(?:BLOCK|IGNORE|block|ignore)$",
      }),
      externalOpenOrderSymbol: Object.freeze({
        type: "string",
        pattern: "^[A-Z0-9]{3,20}$",
      }),
      conservativeBuyEnabled: Object.freeze({
        type: "boolean",
      }),
      conservativeInvestment: Object.freeze({
        type: "number",
      }),
      conservativeOrderQuantity: Object.freeze({
        type: "number",
      }),
      conservativeMinProfit: Object.freeze({
        type: "number",
      }),
      rejectSide: Object.freeze({
        type: "string",
        enum: ["NONE", "BUY", "SELL"],
      }),
      rejectStrategyId: Object.freeze({
        type: "string",
        enum: ["NONE", "CG_coinGrabber", "legacy-position-reducer"],
      }),
      dynamicPriceBoundsEnabled: Object.freeze({
        type: "boolean",
      }),
      dynamicPriceMin: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
      dynamicPriceMax: Object.freeze({
        type: "string",
        pattern: "^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$",
        exclusiveMinimum: "0",
      }),
    }),
  }),
  input: Object.freeze({
    marketPrice: "12.3",
    symbol: "ZROUSDT",
    baseAssetCode: "ZRO",
    quoteAssetCode: "USDT",
    venue: "binance",
    initialBuyPrice: "2",
    quoteBalanceFree: "1000",
    baseBalanceFree: "50",
    priceIncrement: "0.001",
    quantityIncrement: "0.01",
    minQuantity: "0.01",
    minNotional: "5",
    investmentLimit: "100",
    orderQuantity: "5",
    sellQuantity: 50,
    keepQuantity: 1,
    minProfit: 0.2,
    priceStepPercent: 0.05,
    fees: Object.freeze({ makerRate: "0", takerRate: "0" }),
    buyCommissionRate: "0",
    buyCommissionAsset: "BASE",
    pricePrecision: 3,
    quantityPrecision: 2,
    legacyInvested: 100,
    legacyQuantity: 50,
    enableVolatilityProtection: false,
    externalOrdersPolicy: "ignore",
    conservativeBuyEnabled: false,
    conservativeInvestment: 100,
    conservativeOrderQuantity: 5,
    conservativeMinProfit: 0.2,
    rejectSide: "NONE",
    rejectStrategyId: "NONE",
    dynamicPriceBoundsEnabled: false,
    dynamicPriceMin: "0.001",
    dynamicPriceMax: "999999999",
  }),
})


// The successful production-flow case permits exactly one 5-unit BUY at about 2 USDT.
export const RUNTIME_SELL_SUBMISSION_INPUT = Object.freeze({
  ...RUNTIME_FIXTURE.input,
  investmentLimit: "10",
  baseBalanceFree: "50",
  dynamicPriceBoundsEnabled: true,
  dynamicPriceMin: "2.041",
  dynamicPriceMax: "2.050",
})

export const RUNTIME_CUSTOM_CONFIG_INPUT = Object.freeze({
  ...RUNTIME_FIXTURE.input,
  symbol: "ADAUSDT",
  baseAssetCode: "ADA",
  quoteAssetCode: "USDT",
  investmentLimit: "80",
  orderQuantity: "6",
  sellQuantity: 40,
  legacyInvested: 80,
  legacyQuantity: 40,
  baseBalanceFree: "40",
  priceIncrement: "0.01",
  quantityIncrement: "0.1",
  minQuantity: "0.1",
  minNotional: "5",
  pricePrecision: 2,
  quantityPrecision: 1,
})

export const RUNTIME_SCENARIO_READINESS_REASONS = Object.freeze([
  "The remaining infrastructure limitations: the scenario uses a run-local simulated broker and in-memory operational store; it does not prove durable production account or STOP state.",
  "SELL intent/reservation/outcome failures, ambiguous broker placement, terminal-reconciliation persistence failure, STOP persistence failures, deterministic ownership validation, one-attempt/no-retry intent failure and BUY-only STOP admission are covered; real filesystem-backed durability and cross-process replay remain outside this isolated HSR fixture.",
])




// These small strategy values belong to the runtime scenarios, not to the
// operator-maintained market map. Editing or adding an operator pair must not
// require changing a behavioral scenario or its financial oracle.
const RUNTIME_MARKET_STRATEGY_FIXTURES = Object.freeze({
  ARBUSDT: Object.freeze({
    investmentLimit: "12",
    orderQuantity: "100",
    sellQuantity: 2,
    minProfit: 0.01,
    priceStepPercent: 0.3,
    fees: Object.freeze({ makerRate: "0.001", takerRate: "0.001" }),
    legacyPosition: Object.freeze({
      invested: 6,
      quantity: 10,
    }),
    enableVolatilityProtection: false,
  }),
  ADAUSDT: Object.freeze({
    investmentLimit: "12",
    orderQuantity: "80",
    sellQuantity: 1.5,
    minProfit: 0.01,
    priceStepPercent: 0.3,
    fees: Object.freeze({ makerRate: "0.001", takerRate: "0.001" }),
    legacyPosition: Object.freeze({
      invested: 3,
      quantity: 5,
    }),
    enableVolatilityProtection: false,
  }),
  LINEAUSDT: Object.freeze({
    investmentLimit: "12",
    orderQuantity: "7000",
    sellQuantity: 100,
    minProfit: 0.01,
    priceStepPercent: 0.5,
    fees: Object.freeze({ makerRate: "0.001", takerRate: "0.001" }),
    legacyPosition: Object.freeze({
      invested: 20,
      quantity: 10000,
    }),
    enableVolatilityProtection: false,
  }),
})

// TradingRules values below are deterministic offline market metadata fixtures;
// they are not asserted to be a live exchange snapshot.
function createRuntimeFixtureInput({ symbol, baseAssetCode, priceIncrement, quantityIncrement, minQuantity, marketPrice, buyCommissionAsset = "BASE" }) {
  const pair = RUNTIME_MARKET_STRATEGY_FIXTURES[symbol]
  if (!pair) {
    throw new Error(`Missing test-owned LPR runtime fixture for ${symbol}`)
  }
  const marketSpecification = tokenSpecifications[baseAssetCode]?.markets?.[symbol]
  if (!marketSpecification || marketSpecification.quoteAsset !== "USDT") {
    throw new Error(`Missing authoritative token precision specification for ${symbol}`)
  }
  return Object.freeze({
    ...RUNTIME_FIXTURE.input,
    marketPrice,
    symbol,
    baseAssetCode,
    quoteAssetCode: "USDT",
    venue: "binance",
    initialBuyPrice: marketPrice,
    quoteBalanceFree: multiplyDecimal({
      left: pair.investmentLimit,
      right: "2",
    }),
    baseBalanceFree: String(pair.legacyPosition.quantity),
    priceIncrement,
    quantityIncrement,
    minQuantity,
    minNotional: "5",
    investmentLimit: pair.investmentLimit,
    orderQuantity: pair.orderQuantity,
    sellQuantity: pair.sellQuantity,
    keepQuantity: RUNTIME_FIXTURE.input.keepQuantity,
    minProfit: pair.minProfit,
    priceStepPercent: pair.priceStepPercent,
    fees: pair.fees,
    buyCommissionRate: compareDecimal({
      left: pair.fees.makerRate,
      right: "0",
    }) === 0
      ? pair.fees.makerRate
      : maxDecimal({
        left: pair.fees.makerRate,
        right: pair.fees.takerRate,
      }),
    buyCommissionAsset,
    pricePrecision: marketSpecification.pricePrecision,
    quantityPrecision: marketSpecification.quantityPrecision,
    legacyInvested: pair.legacyPosition.invested,
    legacyQuantity: pair.legacyPosition.quantity,
    enableVolatilityProtection: pair.enableVolatilityProtection,
  })
}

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
  const { makerRate, takerRate } = input.fees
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

export const RUNTIME_ARBUSDT_TEST_FIXTURE_INPUT = createRuntimeFixtureInput({
  symbol: "ARBUSDT",
  baseAssetCode: "ARB",
  marketPrice: "0.0986",
  priceIncrement: "0.0001",
  quantityIncrement: "0.1",
  minQuantity: "0.1",
})

// Keep the current market at 0.1058 while the profitable SELL floor is higher;
// the retry must not mutate market data to the planned limit price.
export const RUNTIME_ARBUSDT_FILTER_REJECTION_INPUT = Object.freeze({
  ...RUNTIME_ARBUSDT_TEST_FIXTURE_INPUT,
  marketPrice: "0.1058",
  initialBuyPrice: "0.1058",
})

export const RUNTIME_LINEAUSDT_TEST_FIXTURE_INPUT = createRuntimeFixtureInput({
  symbol: "LINEAUSDT",
  baseAssetCode: "LINEA",
  marketPrice: "0.001611",
  priceIncrement: "0.000001",
  quantityIncrement: "1",
  minQuantity: "1",
})

export const RUNTIME_ADAUSDT_TEST_FIXTURE_INPUT = createRuntimeFixtureInput({
  symbol: "ADAUSDT",
  baseAssetCode: "ADA",
  marketPrice: "0.1204",
  priceIncrement: "0.0001",
  quantityIncrement: "0.1",
  minQuantity: "0.1",
  buyCommissionAsset: "QUOTE",
})



// ADAUSDT uses a test-owned LPR strategy fixture and token precision.
// The scenario explicitly selects the supported BLOCK policy to prove the
// production runtime honors LPR-owned external-order safety.
export const RUNTIME_ADAUSDT_EXTERNAL_ORDER_BLOCK_INPUT = Object.freeze({
  ...createRuntimeFixtureInput({
    symbol: "ADAUSDT",
    baseAssetCode: "ADA",
    marketPrice: "0.131",
    priceIncrement: "0.0001",
    quantityIncrement: "0.1",
    minQuantity: "0.1",
  }),
  externalOrdersPolicy: "block",
  externalOpenOrderSymbol: "ADAUSDT",
})
