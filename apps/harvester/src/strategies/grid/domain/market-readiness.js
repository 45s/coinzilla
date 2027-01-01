import {
  compareDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  SystemCustomError,
} from "@coinzilla/utils"
import { readMarketTradingRules } from "../../../domain/market/read-market-trading-rules.js"
import { createGridSettings } from "./settings.js"

export const GRID_MARKET_READINESS_ERROR_CODES = Object.freeze({
  INVALID_METADATA: "HARVESTER_GRID_MARKET_READINESS_INVALID_METADATA",
  INVALID_SETTINGS: "HARVESTER_GRID_MARKET_READINESS_INVALID_SETTINGS",
  UNSUPPORTED_ORDER_TYPE: "HARVESTER_GRID_MARKET_READINESS_UNSUPPORTED_ORDER_TYPE",
  PRICE_INCREMENT_MISMATCH: "HARVESTER_GRID_MARKET_READINESS_PRICE_INCREMENT_MISMATCH",
  QUANTITY_INCREMENT_MISMATCH: "HARVESTER_GRID_MARKET_READINESS_QUANTITY_INCREMENT_MISMATCH",
  BELOW_MIN_QUANTITY: "HARVESTER_GRID_MARKET_READINESS_BELOW_MIN_QUANTITY",
  ABOVE_MAX_QUANTITY: "HARVESTER_GRID_MARKET_READINESS_ABOVE_MAX_QUANTITY",
  BELOW_MIN_NOTIONAL: "HARVESTER_GRID_MARKET_READINESS_BELOW_MIN_NOTIONAL",
})
const ALLOWED_CODES = Object.values(GRID_MARKET_READINESS_ERROR_CODES)

export class GridMarketReadinessError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    if (!ALLOWED_CODES.includes(code)) {
      throw new TypeError("Grid market-readiness error requires a supported code")
    }
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "GridMarketReadinessError"
  }
}

function fail({ code, symbol, field, message, cause, price, quantity } = {}) {
  throw new GridMarketReadinessError({
    code,
    message,
    context: {
      symbol,
      field,
      ...(price === undefined ? {} : { price }),
      ...(quantity === undefined ? {} : { quantity }),
    },
    ...(cause === undefined ? {} : { cause }),
  })
}

function validateGridSettings({ symbol, pairConfig }) {
  try {
    return createGridSettings({
      ...pairConfig,
      symbol,
    })
  } catch (cause) {
    return fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.INVALID_SETTINGS,
      symbol,
      field: "settings",
      message: `Grid market settings are invalid for exchange readiness: ${cause.message}`,
      cause,
    })
  }
}

function validateIncrement({
  value,
  increment,
  symbol,
  field,
  code,
  message,
  price,
  quantity,
}) {
  let rounded
  try {
    rounded = roundDecimalToIncrement({
      value,
      increment,
      direction: "down",
    })
  } catch (cause) {
    fail({
      code,
      symbol,
      field,
      message,
      cause,
      price,
      quantity,
    })
  }
  if (compareDecimal({
    left: rounded,
    right: value,
  }) !== 0) {
    fail({
      code,
      symbol,
      field,
      message,
      price,
      quantity,
    })
  }
}

function validateGridLevelIncrements({ symbol, price, quantity, constraints }) {
  const priceIncrement = constraints.get("PRICE_INCREMENT").value.amount
  const quantityIncrement = constraints.get("QUANTITY_INCREMENT").value.amount
  validateIncrement({
    value: price,
    increment: priceIncrement,
    symbol,
    field: "price",
    code: GRID_MARKET_READINESS_ERROR_CODES.PRICE_INCREMENT_MISMATCH,
    message: `Grid level price ${price} is not aligned to exchange price increment ${priceIncrement}`,
    price,
    quantity,
  })
  validateIncrement({
    value: quantity,
    increment: quantityIncrement,
    symbol,
    field: "quantity",
    code: GRID_MARKET_READINESS_ERROR_CODES.QUANTITY_INCREMENT_MISMATCH,
    message: `Grid level quantity ${quantity} is not aligned to exchange quantity increment ${quantityIncrement}`,
    price,
    quantity,
  })
}

function validateGridLevelQuantityBounds({ symbol, price, quantity, constraints }) {
  const minQuantity = constraints.get("MIN_QUANTITY").value.amount
  const maxQuantity = constraints.get("MAX_QUANTITY")
  if (compareDecimal({
    left: quantity,
    right: minQuantity,
  }) < 0) {
    fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.BELOW_MIN_QUANTITY,
      symbol,
      field: "quantity",
      message: `Grid initial BUY quantity ${quantity} at ${price} is below MIN_QUANTITY ${minQuantity}`,
      price,
      quantity,
    })
  }
  if (maxQuantity?.status === "SUPPORTED" &&
      compareDecimal({
        left: quantity,
        right: maxQuantity.value.amount,
      }) > 0) {
    fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.ABOVE_MAX_QUANTITY,
      symbol,
      field: "quantity",
      message: `Grid initial BUY quantity ${quantity} at ${price} exceeds MAX_QUANTITY ${maxQuantity.value.amount}`,
      price,
      quantity,
    })
  }
}

function validateGridLevelNotional({ symbol, price, quantity, constraints }) {
  const minNotional = constraints.get("MIN_NOTIONAL").value.amount
  const notional = multiplyDecimal({
    left: price,
    right: quantity,
  })
  if (compareDecimal({
    left: notional,
    right: minNotional,
  }) < 0) {
    fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.BELOW_MIN_NOTIONAL,
      symbol,
      field: "investmentLimit",
      message: `Grid initial BUY notional ${notional} at ${price} is below MIN_NOTIONAL ${minNotional}`,
      price,
      quantity,
    })
  }
}

function validateGridLevel({ symbol, price, quantity, constraints }) {
  validateGridLevelIncrements({
    symbol,
    price,
    quantity,
    constraints,
  })
  validateGridLevelQuantityBounds({
    symbol,
    price,
    quantity,
    constraints,
  })
  validateGridLevelNotional({
    symbol,
    price,
    quantity,
    constraints,
  })
}

function validateGridSellPrice({ symbol, level, metadata }) {
  if (level.sellPrice === undefined || level.sellPrice === "-1") {
    return
  }
  validateIncrement({
    value: level.sellPrice,
    increment: metadata.constraints.get("PRICE_INCREMENT").value.amount,
    symbol,
    field: "sellPrice",
    code: GRID_MARKET_READINESS_ERROR_CODES.PRICE_INCREMENT_MISMATCH,
    message: `Grid paired SELL price ${level.sellPrice} is not aligned to exchange price increment`,
    price: level.sellPrice,
    quantity: level.positionSize,
  })
}

function validateGridLevels({ symbol, settings, metadata }) {
  for (const [price, level] of settings.levelsInfo) {
    validateGridLevel({
      symbol,
      price,
      quantity: level.positionSize,
      constraints: metadata.constraints,
    })
    validateGridSellPrice({
      symbol,
      level,
      metadata,
    })
  }
}

function readGridMarketMetadata({ symbol, marketMetadata }) {
  let metadata
  try {
    metadata = readMarketTradingRules({
      symbol,
      marketMetadata,
    })
  } catch (cause) {
    return fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.INVALID_METADATA,
      symbol,
      field: "marketMetadata",
      message: `Grid exchange metadata is not ready for ${symbol}: ${cause.message}`,
      cause,
    })
  }
  if (!metadata.supportedOrderTypes.includes("LIMIT")) {
    fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.UNSUPPORTED_ORDER_TYPE,
      symbol,
      field: "supportedOrderTypes",
      message: `Exchange does not support the LIMIT order type required by Grid for ${symbol}`,
    })
  }
  return metadata
}

function readDecimalPrecision({ symbol, field, increment }) {
  if (typeof increment !== "string" || !/^\\d+(?:\\.\\d+)?$/.test(increment)) {
    return fail({
      code: GRID_MARKET_READINESS_ERROR_CODES.INVALID_METADATA,
      symbol,
      field,
      message: `Grid exchange ${field} increment must be an exact decimal string`,
    })
  }
  const fraction = increment.split(".")[1] ?? ""
  return fraction.replace(/0+$/, "").length
}

function resolveGridPrecisionFromMetadata({ symbol, metadata }) {
  return Object.freeze({
    pricePrecision: readDecimalPrecision({
      symbol,
      field: "price",
      increment: metadata.constraints.get("PRICE_INCREMENT").value.amount,
    }),
    quantityPrecision: readDecimalPrecision({
      symbol,
      field: "quantity",
      increment: metadata.constraints.get("QUANTITY_INCREMENT").value.amount,
    }),
  })
}

export function resolveGridMarketPrecision({ symbol, marketMetadata } = {}) {
  const metadata = readGridMarketMetadata({
    symbol,
    marketMetadata,
  })
  return resolveGridPrecisionFromMetadata({
    symbol,
    metadata,
  })
}

function createGridMarketMetadataSnapshot({ metadata, precision } = {}) {
  return Object.freeze({
    market: metadata.market,
    tradingRules: metadata.tradingRules,
    supportedOrderTypes: Object.freeze([...metadata.supportedOrderTypes]),
    unvalidatedConstraints: Object.freeze(
      metadata.unvalidatedConstraints.map((item) => Object.freeze({ ...item })),
    ),
    orderType: "LIMIT",
    ...precision,
  })
}

/** Validate generated Grid LIMIT orders against authoritative exchange filters. */
export function validateGridMarketTradingReadiness({
  symbol,
  pairConfig,
  marketMetadata,
} = {}) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("validateGridMarketTradingReadiness requires a symbol")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("validateGridMarketTradingReadiness requires pairConfig")
  }
  const metadata = readGridMarketMetadata({
    symbol,
    marketMetadata,
  })
  const precision = resolveGridPrecisionFromMetadata({
    symbol,
    metadata,
  })
  const settings = validateGridSettings({
    symbol,
    pairConfig: {
      ...pairConfig,
      ...precision,
    },
  })
  validateGridLevels({
    symbol,
    settings,
    metadata,
  })
  return createGridMarketMetadataSnapshot({
    metadata,
    precision,
  })
}
