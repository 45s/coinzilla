import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  calculateFeeAdjustedSellQuantity,
  calculateMinimumSellPrice,
} from "../../../../domain/orders/sell-price.js"

/**
 * Calculate a Conservative recovery SELL plan using exact decimal arithmetic.
 *
 * feeRate is the conservative execution-fee rate resolved by the strategy's
 * commission policy. It reserves for a possible base-asset SELL fee and
 * protects quote proceeds against a possible quote-asset SELL fee. Actual
 * fills and commissions remain authoritative for accounting.
 *
 * @param {object} input
 * @param {string} input.activeQuantity Current strategy-owned base quantity.
 * @param {string} input.keepQuantity Base quantity retained after recovery.
 * @param {string} input.positionSpent Position.spent, the full accumulated BUY cost for this cycle.
 * @param {string} input.saleProceeds Confirmed net SELL proceeds already credited.
 * @param {string} input.minProfit Required minimum net quote profit.
 * @param {string} input.feeRate Conservative fee rate as a decimal fraction.
 * @param {string} input.priceTickSize Exchange price increment.
 * @param {string} input.quantityStepSize Exchange quantity increment.
 * @returns {{ quantity: string, price: string | null, requiredNetProceeds: string }}
 */
function validateRecoverySellPlanInput({ values }) {
  for (const [field, value] of Object.entries(values)) {
    assertDecimalString({ value,
field })
  }
  if (
    compareDecimal({ left: values.activeQuantity,
right: "0" }) <= 0 ||
    compareDecimal({ left: values.keepQuantity,
right: "0" }) < 0 ||
    compareDecimal({ left: values.positionSpent,
right: "0" }) < 0 ||
    compareDecimal({ left: values.saleProceeds,
right: "0" }) < 0 ||
    compareDecimal({ left: values.minProfit,
right: "0.01" }) < 0 ||
    compareDecimal({ left: values.feeRate,
right: "0" }) < 0 ||
    compareDecimal({ left: values.feeRate,
right: "1" }) >= 0 ||
    compareDecimal({ left: values.priceTickSize,
right: "0" }) <= 0 ||
    compareDecimal({ left: values.quantityStepSize,
right: "0" }) <= 0
  ) {
    throw new RangeError("Invalid Conservative recovery SELL plan inputs")
  }
}

function calculateRequiredNetProceeds({ positionSpent, minProfit, saleProceeds }) {
  return maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: addDecimal({ left: positionSpent,
right: minProfit }),
      right: saleProceeds,
    }),
  })
}

/**
 * Calculate a Conservative recovery SELL plan using exact decimal arithmetic.
 *
 * feeRate is the conservative execution-fee rate resolved by the strategy's
 * commission policy. It reserves for a possible base-asset SELL fee and
 * protects quote proceeds against a possible quote-asset SELL fee. Actual
 * fills and commissions remain authoritative for accounting.
 *
 * @param {object} input
 * @param {string} input.activeQuantity Current strategy-owned base quantity.
 * @param {string} input.keepQuantity Base quantity retained after recovery.
 * @param {string} input.positionSpent Position.spent, the full accumulated BUY cost for this cycle.
 * @param {string} input.saleProceeds Confirmed net SELL proceeds already credited.
 * @param {string} input.minProfit Required minimum net quote profit.
 * @param {string} input.feeRate Conservative fee rate as a decimal fraction.
 * @param {string} input.priceTickSize Exchange price increment.
 * @param {string} input.quantityStepSize Exchange quantity increment.
 * @returns {{ quantity: string, price: string | null, requiredNetProceeds: string }}
 */
export function calculateRecoverySellPlan({
  activeQuantity,
  keepQuantity,
  positionSpent,
  saleProceeds,
  minProfit,
  feeRate,
  priceTickSize,
  quantityStepSize,
} = {}) {
  const values = {
    activeQuantity,
    keepQuantity,
    positionSpent,
    saleProceeds,
    minProfit,
    feeRate,
    priceTickSize,
    quantityStepSize,
  }
  validateRecoverySellPlanInput({ values })

  const quantity = calculateFeeAdjustedSellQuantity({
    activeQuantity,
    keepQuantity,
    feeRate,
    quantityStepSize,
  })
  const requiredNetProceeds = calculateRequiredNetProceeds({
    positionSpent,
    minProfit,
    saleProceeds,
  })
  if (compareDecimal({ left: quantity,
right: "0" }) <= 0) {
    return Object.freeze({
      quantity: "0",
      price: null,
      requiredNetProceeds,
    })
  }
  if (compareDecimal({ left: requiredNetProceeds,
right: "0" }) === 0) {
    return Object.freeze({ quantity,
price: null,
requiredNetProceeds })
  }
  const price = calculateMinimumSellPrice({
    quantity,
    requiredNetProceeds,
    feeRate,
    priceTickSize,
  })
  return Object.freeze({ quantity,
price,
requiredNetProceeds })
}
