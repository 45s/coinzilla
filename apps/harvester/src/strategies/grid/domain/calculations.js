import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "./calculation-error.js"
import {
  multiplyDivideToMarketPrecision,
  subtractToMarketPrecision,
} from "./market-precision.js"

/**
 * Pure calculations ported from Farmzilla Grid helpers.
 * Keep this strategy independent from Coin Grabber, including Aggressive.
 */

/** Resolve the configured level that owns an order price, including the upper SELL boundary. */
export function resolveGridOrderLevel({ levelsInfo, side, price } = {}) {
  if (!(levelsInfo instanceof Map)) {
    throw new TypeError("levelsInfo must be a Map")
  }
  const exactLevel = levelsInfo.get(price)
  if (exactLevel) {
    return exactLevel
  }
  if (side !== "SELL") {
    return undefined
  }
  return [...levelsInfo.values()].find((level) => level.sellPrice === price)
}

function validateReplacementOrderShape({
    executedOrder,
    settings,
  }) {
  if (!executedOrder || !settings || !(settings.levelsInfo instanceof Map)) {
    throw new TypeError("Executed order and valid grid settings are required")
  }
}

function validateReplacementOrderValues({
    side,
    price,
    quantity,
    commission,
  }) {
  if (side !== "BUY" && side !== "SELL") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Executed order side must be BUY or SELL",
      context: { field: "side" },
    })
  }
  if (!Number.isFinite(price) || price <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Executed order price must be greater than zero",
      context: { field: "price" },
    })
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Executed order quantity must be greater than zero",
      context: { field: "quantity" },
    })
  }
  if (commission !== undefined && (!Number.isFinite(commission) || commission < 0)) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Executed order commission must be non-negative",
      context: { field: "commission" },
    })
  }
}

function resolveReplacementLevel({ settings, side, price }) {
  const levelInfo = resolveGridOrderLevel({
    levelsInfo: settings.levelsInfo,
    side,
    price,
  })
  if (!levelInfo) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.ORDER_LEVEL_NOT_CONFIGURED,
      message: `Executed price ${price} is not a configured grid level`,
      context: { price },
    })
  }
  const boundaryBuyPrice = side === "SELL" && !settings.levelsInfo.has(price)
    ? [...settings.levelsInfo.keys()].at(-1)
    : undefined
  return {
    levelInfo,
    boundaryBuyPrice,
  }
}

function validateReplacementInput({ executedOrder, settings }) {
  validateReplacementOrderShape({
    executedOrder,
    settings,
  })
  const { side, commission, price, quantity } = executedOrder
  validateReplacementOrderValues({
    side,
    price,
    quantity,
    commission,
  })
  const { levelInfo, boundaryBuyPrice } = resolveReplacementLevel({
    settings,
    side,
    price,
  })
  return {
    side,
    commission: commission ?? 0,
    price,
    quantity,
    levelInfo,
    boundaryBuyPrice,
  }
}

function calculateNetQuantity({ quantity,
commission,
quantityPrecision }) {
  const adjustedQuantity = subtractToMarketPrecision({
    minuend: quantity,
    subtrahend: commission,
    precision: quantityPrecision,
  })
  if (!Number.isFinite(adjustedQuantity) || adjustedQuantity <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.NET_QUANTITY_NOT_POSITIVE,
      message: "Executed quantity after commission must be greater than zero",
      context: { field: "quantityAfterCommission" },
    })
  }
  return adjustedQuantity
}

function calculateReplacementPrice({
  side,
  commission,
  price,
  quantity,
  adjustedQuantity,
  pricePrecision,
  levelInfo,
  boundaryBuyPrice,
  executedOrder,
  logger,
}) {
  const { buyPrice,
  sellPrice } = levelInfo
  if (commission === 0) {
    return side === "BUY" ? sellPrice : boundaryBuyPrice ?? buyPrice
  }
  logger.warn({
    why: `${executedOrder.orderId} order executed with commission: ${commission}`,
    executedOrder,
  })
  if (side !== "BUY") {
    return boundaryBuyPrice ?? buyPrice
  }
  const breakEvenPrice = multiplyDivideToMarketPrecision({
    multiplicand: price,
    multiplier: quantity,
    divisor: adjustedQuantity,
    precision: pricePrecision,
  })
  return Math.max(sellPrice,
  breakEvenPrice)
}

/** Farmzilla parity: opposite side at the paired level; deduct base commission. */
export function calculateGridReplacementOrder({
  executedOrder,
  settings,
  logger = { warn() {} },
} = {}) {
  const validated = validateReplacementInput({ executedOrder,
  settings })
  const adjustedQuantity = calculateNetQuantity({
    quantity: validated.quantity,
    commission: validated.commission,
    quantityPrecision: settings.quantityPrecision,
  })
  const price = calculateReplacementPrice({
    ...validated,
    adjustedQuantity,
    pricePrecision: settings.pricePrecision,
    executedOrder,
    logger,
  })
  return {
    side: validated.side === "BUY" ? "SELL" : "BUY",
    price,
    quantity: adjustedQuantity,
  }
}

/** Return configured BUY levels strictly below current price, highest first. */
export function findGridBuyPriceLevels({ currentPrice,
levelsInfo } = {}) {
  if (!(levelsInfo instanceof Map)) {
    throw new TypeError("levelsInfo must be a Map")
  }
  const prices = []
  for (const configuredPrice of [...levelsInfo.keys()].reverse()) {
    const price = Number(configuredPrice)
    if (price < currentPrice) {
      prices.push(price)
    }
  }
  return prices
}
