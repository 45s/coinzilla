import { randomUUID } from "node:crypto"

/**
 * Farmzilla-compatible Grid settings and level construction.
 * This module contains no broker, persistence, environment, or exchange access.
 */
function precise({ value,
precision }) {
  return Number(value.toPrecision(precision))
}

function validateNumericSettings(settings) {
  const numericFields = {
    minRangePrice: settings.minRangePrice,
    maxRangePrice: settings.maxRangePrice,
    levels: settings.levels,
    amount: settings.amount,
    precision: settings.precision,
    quantityPrecision: settings.quantityPrecision,
  }
  for (const [field,
  value] of Object.entries(numericFields)) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${field} must be a finite number`)
    }
  }
}

function validateGridRange({ minRangePrice,
maxRangePrice,
levels,
amount }) {
  if (minRangePrice <= 0 || maxRangePrice <= 0) {
    throw new RangeError("grid range prices must be greater than zero")
  }
  if (minRangePrice >= maxRangePrice) {
    throw new RangeError("minRangePrice must be below maxRangePrice")
  }
  if (!Number.isInteger(levels) || levels < 1) {
    throw new RangeError("levels must be a positive integer")
  }
  if (amount <= 0) {
    throw new RangeError("amount must be greater than zero")
  }
}

function validatePrecision({ precision,
quantityPrecision }) {
  if (!Number.isInteger(precision) || precision < 1 || precision > 100) {
    throw new RangeError("precision must be an integer from 1 to 100")
  }
  if (!Number.isInteger(quantityPrecision) || quantityPrecision < 0 || quantityPrecision > 100) {
    throw new RangeError("quantityPrecision must be an integer from 0 to 100")
  }
}

function validateMarketSettings({ symbol,
makerFee,
takerFee }) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("symbol must be a non-empty string")
  }
  if (!Number.isFinite(makerFee) || !Number.isFinite(takerFee)) {
    throw new TypeError("makerFee and takerFee must be finite numbers")
  }
}

function resolveSettingsId(settingsId) {
  const resolvedSettingsId = settingsId ?? randomUUID()
  if (typeof resolvedSettingsId !== "string" || !resolvedSettingsId.trim()) {
    throw new TypeError("settingsId must be a non-empty string")
  }
  return resolvedSettingsId
}

function calculateGridDimensions({ minRangePrice,
maxRangePrice,
levels,
amount,
precision,
quantityPrecision }) {
  const interval = precise({
    value: (maxRangePrice - minRangePrice) / levels,
    precision,
  })
  const orderQuoteAmountPerLevel = amount / levels
  const lastBuyPrice = maxRangePrice - interval
  const positionSize = Number((orderQuoteAmountPerLevel / lastBuyPrice).toFixed(quantityPrecision))
  if (!Number.isFinite(interval) || interval <= 0) {
    throw new RangeError("grid interval must be greater than zero at configured precision")
  }
  if (!Number.isFinite(positionSize) || positionSize <= 0) {
    throw new RangeError("grid position size must be greater than zero")
  }
  return { interval,
  positionSize }
}

function createLevelsInfo({ minRangePrice,
interval,
levels,
precision }) {
  const levelsInfo = new Map()
  const getPrice = (index) => precise({
    value: minRangePrice + interval * index,
    precision,
  })
  for (let index = 0; index < levels; index += 1) {
    const price = getPrice(index)
    levelsInfo.set(price,
    {
      orders: [],
      buyPrice: index === 0 ? -1 : getPrice(index - 1),
      sellPrice: getPrice(index + 1),
    })
  }
  if (levelsInfo.size !== levels) {
    throw new RangeError("configured precision collapses multiple grid levels to the same price")
  }
  return levelsInfo
}

export function createGridSettings(settings = {}) {
  validateNumericSettings(settings)
  validateGridRange(settings)
  validatePrecision(settings)
  validateMarketSettings(settings)
  const settingsId = resolveSettingsId(settings.settingsId)
  const dimensions = calculateGridDimensions(settings)
  const levelsInfo = createLevelsInfo({
    minRangePrice: settings.minRangePrice,
    interval: dimensions.interval,
    levels: settings.levels,
    precision: settings.precision,
  })
  return {
    minRangePrice: settings.minRangePrice,
    maxRangePrice: settings.maxRangePrice,
    levels: settings.levels,
    amount: settings.amount,
    symbol: settings.symbol.trim(),
    makerFee: settings.makerFee,
    takerFee: settings.takerFee,
    precision: settings.precision,
    quantityPrecision: settings.quantityPrecision,
    settingsId,
    interval: dimensions.interval,
    positionSize: dimensions.positionSize,
    levelsInfo,
  }
}
