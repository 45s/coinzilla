import { assertDecimalString, compareDecimal } from "@coinzilla/utils"

function assertPositiveAmount({ value, field }) {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be an exact decimal string`)
  }
  assertDecimalString({
    value,
    field,
  })
  if (compareDecimal({
    left: value,
    right: "0",
  }) <= 0) {
    throw new RangeError(`${field} must be greater than zero`)
  }
}

function assertFractionalFeeRate({ value, field }) {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be an exact decimal string`)
  }
  assertDecimalString({
    value,
    field,
  })
  if (compareDecimal({
    left: value,
    right: "0",
  }) < 0 || compareDecimal({
    left: value,
    right: "1",
  }) >= 0) {
    throw new RangeError(`${field} must be a fractional fee rate from 0 inclusive to 1 exclusive`)
  }
}

/**
 * Validate and freeze the strategy-neutral financial configuration vocabulary.
 *
 * Investment limits are quote-asset budgets; order quantities are base-asset
 * amounts; fee rates are fractional decimal rates (0.001 means 0.1%).
 * Strategy-specific fee selection and reservation policy stays in each strategy.
 *
 * @param {{investmentLimit: string, orderQuantity: string, fees: {makerRate: string, takerRate: string}}} configuration
 * @returns {Readonly<{investmentLimit: string, orderQuantity: string, fees: Readonly<{makerRate: string, takerRate: string}>}>}
 */
export function normalizeFinancialConfiguration(configuration = {}) {
  if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) {
    throw new TypeError("Financial configuration must be an object")
  }
  for (const field of ["investment", "makerPercent", "takerPercent", "makerFee", "takerFee", "amount"]) {
    if (Object.hasOwn(configuration, field)) {
      throw new TypeError(`Financial configuration uses legacy field ${field}; use the shared financial vocabulary`)
    }
  }
  const { investmentLimit, orderQuantity, fees } = configuration
  if (!fees || typeof fees !== "object" || Array.isArray(fees)) {
    throw new TypeError("Financial configuration requires fees.makerRate and fees.takerRate")
  }
  if (Object.keys(fees).some((field) => field !== "makerRate" && field !== "takerRate")) {
    throw new TypeError("Financial configuration fees supports only makerRate and takerRate")
  }
  assertPositiveAmount({
    value: investmentLimit,
    field: "investmentLimit",
  })
  assertPositiveAmount({
    value: orderQuantity,
    field: "orderQuantity",
  })
  assertFractionalFeeRate({
    value: fees.makerRate,
    field: "fees.makerRate",
  })
  assertFractionalFeeRate({
    value: fees.takerRate,
    field: "fees.takerRate",
  })
  return Object.freeze({
    investmentLimit,
    orderQuantity,
    fees: Object.freeze({
      makerRate: fees.makerRate,
      takerRate: fees.takerRate,
    }),
  })
}
