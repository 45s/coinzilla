const ALLOWED_PERCENTAGES = new Set([1, 2, 5, 10, 25, 50, 100])

interface ParsedDecimal {
  readonly coefficient: bigint
  readonly scale: number
}

export type FuturesOrderSizingResult =
  | { readonly ok: true; readonly quantity: string; readonly marginBudget: string }
  | { readonly ok: false; readonly reason: string }

function parsePositiveDecimal(value: string): ParsedDecimal | null {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return null
  const [whole, fraction = ""] = value.split(".")
  const coefficient = BigInt(whole + fraction)
  return coefficient > 0n ? { coefficient, scale: fraction.length } : null
}

function powerOfTen(scale: number): bigint {
  return 10n ** BigInt(scale)
}

function formatDecimal(value: bigint, scale: number): string {
  const digits = value.toString().padStart(scale + 1, "0")
  if (scale === 0) return digits
  const whole = digits.slice(0, -scale)
  const fraction = digits.slice(-scale).replace(/0+$/, "")
  return fraction ? whole + "." + fraction : whole
}

function compareDecimals(left: ParsedDecimal, right: ParsedDecimal): number {
  const scale = Math.max(left.scale, right.scale)
  const leftValue = left.coefficient * powerOfTen(scale - left.scale)
  const rightValue = right.coefficient * powerOfTen(scale - right.scale)
  return leftValue === rightValue ? 0 : leftValue > rightValue ? 1 : -1
}

export function calculateFuturesOrderQuantity(input: {
  readonly availableBalance: string
  readonly percentage: number
  readonly leverage: number
  readonly price: string
  readonly quantityPrecision: number
  readonly minimumQuantity: string
  readonly maximumQuantity?: string
}): FuturesOrderSizingResult {
  if (!ALLOWED_PERCENTAGES.has(input.percentage)) {
    return { ok: false, reason: "Choose one of the supported balance percentages." }
  }
  const balance = parsePositiveDecimal(input.availableBalance)
  if (!balance) {
    return { ok: false, reason: "Available Futures collateral balance is unavailable." }
  }
  const price = parsePositiveDecimal(input.price)
  if (!price) {
    return { ok: false, reason: "A fresh positive order price is required." }
  }
  if (!Number.isSafeInteger(input.leverage) || input.leverage <= 0) {
    return { ok: false, reason: "Current symbol leverage is unavailable." }
  }
  if (!Number.isSafeInteger(input.quantityPrecision) || input.quantityPrecision < 0 || input.quantityPrecision > 18) {
    return { ok: false, reason: "Verified Futures quantity precision is unavailable." }
  }
  const minimum = parsePositiveDecimal(input.minimumQuantity)
  if (!minimum) {
    return { ok: false, reason: "Verified Futures minimum quantity is unavailable." }
  }

  const marginNumerator = balance.coefficient * BigInt(input.percentage)
  const marginScale = balance.scale + 2
  const marginBudget = formatDecimal(marginNumerator, marginScale)
  // Futures quantity is derived from the initial-margin budget, leverage and order price.
  const quantityNumerator = balance.coefficient
    * BigInt(input.percentage)
    * BigInt(input.leverage)
    * powerOfTen(price.scale + input.quantityPrecision)
  const quantityDenominator = powerOfTen(balance.scale) * 100n * price.coefficient
  const quantityUnits = quantityNumerator / quantityDenominator
  if (quantityUnits <= 0n) {
    return { ok: false, reason: "Calculated quantity rounds to zero at the exchange precision." }
  }
  const quantity = formatDecimal(quantityUnits, input.quantityPrecision)
  const parsedQuantity = parsePositiveDecimal(quantity)
  if (!parsedQuantity || compareDecimals(parsedQuantity, minimum) < 0) {
    return {
      ok: false,
      reason: "Calculated quantity is below the exchange minimum of " + input.minimumQuantity + ".",
    }
  }
  if (input.maximumQuantity !== undefined) {
    const maximum = parsePositiveDecimal(input.maximumQuantity)
    if (!maximum || compareDecimals(parsedQuantity, maximum) > 0) {
      return {
        ok: false,
        reason: "Calculated quantity exceeds the exchange maximum of " + input.maximumQuantity + ".",
      }
    }
  }
  return {
    ok: true,
    quantity,
    marginBudget,
  }
}
