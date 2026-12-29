/**
 * Pure calculations ported from Farmzilla classic Grid helpers.
 * Keep this strategy independent from Coin Grabber, including Aggressive.
 */
function roundToPrecision(value, precision) {
  return Number(Math.round(value + `e+${precision}`) + `e-${precision}`)
}

/** Return configured BUY levels strictly below current price, highest first. */
export function findGridBuyPriceLevels({ currentPrice,
levelsInfo } = {}) {
  if (!(levelsInfo instanceof Map)) { throw new TypeError("levelsInfo must be a Map") }
  return Array.from(levelsInfo.keys()).reverse().reduce((prices,
  configuredPrice) => {
    const price = Number(configuredPrice)
    if (price < currentPrice) { prices.push(price) }
    return prices
  },
  [])
}

/**
 * Farmzilla parity: opposite side at the paired level; deduct base commission.
 * For a BUY fill, raise SELL price to commission-adjusted break-even if needed.
 */
export function calculateGridReplacementOrder({ executedOrder,
settings,
logger = { warn() {} } } = {}) {
  if (!executedOrder || !settings || !(settings.levelsInfo instanceof Map)) {
    throw new TypeError("Executed order and valid grid settings are required")
  }
  const { side,
  commission,
  price,
  quantity } = executedOrder
  if (side !== "BUY" && side !== "SELL") { throw new TypeError("Executed order side must be BUY or SELL") }
  if (!Number.isFinite(price) || price <= 0) { throw new RangeError("Executed order price must be greater than zero") }
  if (!Number.isFinite(quantity) || quantity <= 0) { throw new RangeError("Executed order quantity must be greater than zero") }
  if (commission !== undefined && (!Number.isFinite(commission) || commission < 0)) { throw new RangeError("Executed order commission must be non-negative") }
  const { precision,
  sizePrecision,
  levelsInfo } = settings
  const levelInfo = levelsInfo.get(price)
  if (!levelInfo) { throw new RangeError(`Executed price ${price} is not a configured grid level`) }
  const adjustedQuantity = Number((quantity - (commission || 0)).toFixed(sizePrecision))
  if (!Number.isFinite(adjustedQuantity) || adjustedQuantity <= 0) {
    throw new RangeError("Executed quantity after commission must be greater than zero")
  }
  const isBuySide = side === "BUY"
  const calculatePrice = () => {
    const { buyPrice,
    sellPrice } = levelInfo
    if (!commission) { return isBuySide ? sellPrice : buyPrice }
    logger.warn({ why: `${executedOrder.orderId} order executed with commission: ${commission}`,
    executedOrder })
    if (isBuySide) {
      const breakEvenPrice = roundToPrecision((price * quantity) / adjustedQuantity,
      precision)
      return sellPrice < breakEvenPrice ? breakEvenPrice : sellPrice
    }
    return buyPrice
  }
  return { side: isBuySide ? "SELL" : "BUY",
  price: calculatePrice(),
  quantity: adjustedQuantity }
}
