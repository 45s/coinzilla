import { randomUUID } from "node:crypto"
import { normalizeFeeConfiguration } from "../../../shared/domain/financial-configuration.js"
import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  ensure,
  maxDecimal,
  multiplyDecimal,
} from "@coinzilla/utils"
import {
  createGridSettingsError,
  GRID_SETTINGS_ERROR_CODES,
} from "./settings-error.js"
import {
  addMultiplyToMarketPrecision,
  subtractDivideToMarketPrecision,
} from "./market-precision.js"

function validateGridFees(fees = {
  makerRate: "0",
  takerRate: "0",
}) {
  try {
    const normalized = normalizeFeeConfiguration(fees)
    return Object.freeze({
      ...normalized,
      reservedRate: maxDecimal({
        left: normalized.makerRate,
        right: normalized.takerRate,
      }),
    })
  } catch (cause) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_FEES,
      message: cause.message,
      context: {
        field: "fees",
      },
      cause,
    })
  }
}
/**
 * Farmzilla-compatible Grid settings and level construction.
 * This module contains no broker, persistence, environment, or exchange access.
 */
function validateNumericSettings(settings) {
  const numericFields = {
    levels: settings.levels,
    pricePrecision: settings.pricePrecision,
    quantityPrecision: settings.quantityPrecision,
  }
  for (const [field,
  value] of Object.entries(numericFields)) {
    if (!Number.isFinite(value)) {
      throw createGridSettingsError({
        code: GRID_SETTINGS_ERROR_CODES.INVALID_NUMBER,
        message: `${field} must be a finite number`,
        context: { field },
      })
    }
  }
}

function validateGridRangePrices({ minRangePrice, maxRangePrice }) {
  if (typeof minRangePrice !== "string" || typeof maxRangePrice !== "string") {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_NUMBER,
      message: "minRangePrice and maxRangePrice must be exact decimal strings",
      context: {
        field: "minRangePrice,maxRangePrice",
      },
    })
  }
  for (const [field, value] of [["minRangePrice", minRangePrice], ["maxRangePrice", maxRangePrice]]) {
    try {
      assertDecimalString({
        value,
        field,
      })
    } catch {
      throw createGridSettingsError({
        code: GRID_SETTINGS_ERROR_CODES.INVALID_NUMBER,
        message: `${field} must be a valid exact decimal string`,
        context: {
          field,
        },
      })
    }
  }
  if (compareDecimal({
    left: minRangePrice,
    right: "0",
  }) <= 0 || compareDecimal({
    left: maxRangePrice,
    right: "0",
  }) <= 0) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_RANGE,
      message: "grid range prices must be greater than zero",
    })
  }
  if (compareDecimal({
    left: minRangePrice,
    right: maxRangePrice,
  }) >= 0) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_RANGE,
      message: "minRangePrice must be below maxRangePrice",
    })
  }
}

function validateGridInvestmentLimit({ investmentLimit }) {
  if (typeof investmentLimit !== "string") {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_NUMBER,
      message: "investmentLimit must be an exact decimal string",
      context: {
        field: "investmentLimit",
      },
    })
  }
  try {
    assertDecimalString({
      value: investmentLimit,
      field: "investmentLimit",
    })
  } catch {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_AMOUNT,
      message: "investmentLimit must be a valid decimal string",
      context: {
        field: "investmentLimit",
      },
    })
  }
  if (compareDecimal({
    left: investmentLimit,
    right: "0",
  }) <= 0) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_AMOUNT,
      message: "investmentLimit must be greater than zero",
      context: {
        field: "investmentLimit",
      },
    })
  }
}

function validateGridRange({ minRangePrice, maxRangePrice, levels, investmentLimit }) {
  validateGridRangePrices({
    minRangePrice,
    maxRangePrice,
  })
  if (!Number.isInteger(levels) || levels < 1) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_LEVEL_COUNT,
      message: "levels must be a positive integer",
      context: {
        field: "levels",
      },
    })
  }
  validateGridInvestmentLimit({
    investmentLimit,
  })
}

function validatePrecision({ pricePrecision,
quantityPrecision }) {
  if (!Number.isInteger(pricePrecision) || pricePrecision < 0 || pricePrecision > 100) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_PRICE_PRECISION,
      message: "pricePrecision must be an integer from 0 to 100",
      context: { field: "pricePrecision" },
    })
  }
  if (!Number.isInteger(quantityPrecision) || quantityPrecision < 0 || quantityPrecision > 100) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_QUANTITY_PRECISION,
      message: "quantityPrecision must be an integer from 0 to 100",
      context: { field: "quantityPrecision" },
    })
  }
}

function validateMarketSettings({ symbol }) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_SYMBOL,
      message: "symbol must be a non-empty string",
      context: { field: "symbol" },
    })
  }
}

function resolveSettingsId(settingsId) {
  const resolvedSettingsId = settingsId ?? randomUUID()
  if (typeof resolvedSettingsId !== "string" || !resolvedSettingsId.trim()) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_SETTINGS_ID,
      message: "settingsId must be a non-empty string",
      context: { field: "settingsId" },
    })
  }
  return resolvedSettingsId
}

function calculateGridPriceAtIndex({
  minRangePrice,
  interval,
  index,
  pricePrecision,
}) {
  return addMultiplyToMarketPrecision({
    base: minRangePrice,
    increment: interval,
    multiplier: String(index),
    precision: pricePrecision,
  })
}

function calculateGridPositionSize({
  perLevelInvestmentLimit,
  price,
  feeAdjustedPriceMultiplier,
  quantityPrecision,
}) {
  const feeAdjustedPrice = multiplyDecimal({
    left: price,
    right: feeAdjustedPriceMultiplier,
  })
  const positionSize = divideDecimal({
    left: perLevelInvestmentLimit,
    right: feeAdjustedPrice,
    scale: quantityPrecision,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
  if (compareDecimal({
    left: positionSize,
    right: "0",
  }) <= 0) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_POSITION_SIZE,
      message: `Grid investmentLimit / levels cannot fund a positive order at price ${price} and configured quantity precision`,
      context: {
        field: "investmentLimit",
        price,
      },
    })
  }
  return positionSize
}

function calculateGridPositionSizes({
  minRangePrice,
  interval,
  levels,
  pricePrecision,
  quantityPrecision,
  perLevelInvestmentLimit,
  fees,
}) {
  const feeAdjustedPriceMultiplier = addDecimal({
    left: "1",
    right: fees.reservedRate,
  })
  const positionSizes = new Map()
  for (let index = 0; index < levels; index += 1) {
    const price = calculateGridPriceAtIndex({
      minRangePrice,
      interval,
      index,
      pricePrecision,
    })
    positionSizes.set(price, calculateGridPositionSize({
      perLevelInvestmentLimit,
      price,
      feeAdjustedPriceMultiplier,
      quantityPrecision,
    }))
  }
  return positionSizes
}

function calculateGridDimensions({
  minRangePrice,
  maxRangePrice,
  levels,
  investmentLimit,
  pricePrecision,
  quantityPrecision,
  fees,
}) {
  const interval = subtractDivideToMarketPrecision({
    minuend: maxRangePrice,
    subtrahend: minRangePrice,
    divisor: String(levels),
    precision: pricePrecision,
  })
  if (compareDecimal({
    left: interval,
    right: "0",
  }) <= 0) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.INVALID_INTERVAL,
      message: "grid interval must be greater than zero at configured precision",
    })
  }
  const perLevelInvestmentLimit = divideDecimal({
    left: investmentLimit,
    right: String(levels),
    scale: 36,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
  const positionSizes = calculateGridPositionSizes({
    minRangePrice,
    interval,
    levels,
    pricePrecision,
    quantityPrecision,
    perLevelInvestmentLimit,
    fees,
  })
  return {
    interval,
    perLevelInvestmentLimit,
    positionSizes,
  }
}

function createLevelsInfo({ minRangePrice,
interval,
levels,
pricePrecision,
positionSizes }) {
  const levelsInfo = new Map()
  const getPrice = (index) => calculateGridPriceAtIndex({
    minRangePrice,
    interval,
    index,
    pricePrecision,
  })
  for (let index = 0; index < levels; index += 1) {
    const price = getPrice(index)
    levelsInfo.set(price,
    {
      orders: [],
      buyPrice: index === 0 ? "-1" : getPrice(index - 1),
      sellPrice: getPrice(index + 1),
      positionSize: positionSizes.get(price),
    })
  }
  if (levelsInfo.size !== levels) {
    throw createGridSettingsError({
      code: GRID_SETTINGS_ERROR_CODES.LEVEL_PRECISION_COLLISION,
      message: "configured precision collapses multiple grid levels to the same price",
    })
  }
  return levelsInfo
}

export function createGridSettings(settings = {}) {
  ensure.plainObject({
    value: settings,
    name: "settings",
  })
  validateNumericSettings(settings)
  validateGridRange(settings)
  validatePrecision(settings)
  validateMarketSettings(settings)
  const fees = validateGridFees(settings.fees)
  const settingsId = resolveSettingsId(settings.settingsId)
  const dimensions = calculateGridDimensions({
    ...settings,
    fees,
  })
  const levelsInfo = createLevelsInfo({
    minRangePrice: settings.minRangePrice,
    interval: dimensions.interval,
    levels: settings.levels,
    pricePrecision: settings.pricePrecision,
    positionSizes: dimensions.positionSizes,
  })
  return {
    minRangePrice: settings.minRangePrice,
    maxRangePrice: settings.maxRangePrice,
    levels: settings.levels,
    investmentLimit: settings.investmentLimit,
    symbol: settings.symbol.trim(),
    pricePrecision: settings.pricePrecision,
    quantityPrecision: settings.quantityPrecision,
    fees,
    settingsId,
    interval: dimensions.interval,
    levelsInfo,
  }
}
