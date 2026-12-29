import { randomUUID } from "node:crypto"

/**
 * Farmzilla-compatible classic Grid settings and level construction.
 * This module contains no broker, persistence, environment, or exchange access.
 */
function precise(value, precision) {
  return Number(value.toPrecision(precision))
}

export function createGridSettings({
  minRangePrice,
  maxRangePrice,
  levels,
  amount,
  symbol,
  makerFee,
  takerFee,
  precision,
  sizePrecision,
  settingsId,
} = {}) {
  const numericFields = { minRangePrice,
  maxRangePrice,
  levels,
  amount,
  precision,
  sizePrecision }
  for (const [field,
  value] of Object.entries(numericFields)) {
    if (!Number.isFinite(value)) { throw new TypeError(`${field} must be a finite number`) }
  }
  if (minRangePrice <= 0 || maxRangePrice <= 0) { throw new RangeError("grid range prices must be greater than zero") }
  if (minRangePrice >= maxRangePrice) { throw new RangeError("minRangePrice must be below maxRangePrice") }
  if (!Number.isInteger(levels) || levels < 1) { throw new RangeError("levels must be a positive integer") }
  if (amount <= 0) { throw new RangeError("amount must be greater than zero") }
  if (!Number.isInteger(precision) || precision < 1 || precision > 100) { throw new RangeError("precision must be an integer from 1 to 100") }
  if (!Number.isInteger(sizePrecision) || sizePrecision < 1 || sizePrecision > 100) { throw new RangeError("sizePrecision must be an integer from 1 to 100") }
  if (typeof symbol !== "string" || !symbol.trim()) { throw new TypeError("symbol must be a non-empty string") }
  if (!Number.isFinite(makerFee) || !Number.isFinite(takerFee)) { throw new TypeError("makerFee and takerFee must be finite numbers") }

  const resolvedSettingsId = settingsId ?? randomUUID()
  if (typeof resolvedSettingsId !== "string" || !resolvedSettingsId.trim()) { throw new TypeError("settingsId must be a non-empty string") }
  const interval = precise((maxRangePrice - minRangePrice) / levels,
  precision)
  const orderQuoteAmountPerLevel = amount / levels
  const lastBuyPrice = maxRangePrice - interval
  const positionSize = precise(orderQuoteAmountPerLevel / lastBuyPrice,
  sizePrecision)
  if (!Number.isFinite(interval) || interval <= 0) { throw new RangeError("grid interval must be greater than zero at configured precision") }
  if (!Number.isFinite(positionSize) || positionSize <= 0) { throw new RangeError("grid position size must be greater than zero") }
  const levelsInfo = new Map()
  const getPrice = (index) => precise(minRangePrice + interval * index,
  precision)

  for (let index = 0; index < levels; index += 1) {
    const price = getPrice(index)
    levelsInfo.set(price,
    {
      orders: [],
      buyPrice: index === 0 ? -1 : getPrice(index - 1),
      sellPrice: getPrice(index + 1),
    })
  }

  if (levelsInfo.size !== levels) { throw new RangeError("configured precision collapses multiple grid levels to the same price") }

  return {
    minRangePrice,
    maxRangePrice,
    levels,
    amount,
    symbol: symbol.trim(),
    makerFee,
    takerFee,
    precision,
    sizePrecision,
    settingsId: resolvedSettingsId,
    interval,
    positionSize,
    levelsInfo,
  }
}
