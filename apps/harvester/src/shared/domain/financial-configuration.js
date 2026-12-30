import { assertDecimalString, compareDecimal } from "@coinzilla/utils"
import {
  createFinancialConfigurationError,
  FINANCIAL_CONFIGURATION_ERROR_CODES,
} from "./financial-configuration-error.js"

function throwConfigurationError({ code, field, message, cause } = {}) {
  throw createFinancialConfigurationError({
    code,
    field,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function assertPositiveAmount({ value, field }) {
  if (typeof value !== "string") {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_AMOUNT,
      field,
      message: `${field} must be an exact decimal string`,
      cause: new TypeError(`${field} must be an exact decimal string`),
    })
  }
  try {
    assertDecimalString({
      value,
      field,
    })
  } catch (cause) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_AMOUNT,
      field,
      message: `${field} must be a valid exact decimal amount`,
      cause,
    })
  }
  if (compareDecimal({
    left: value,
    right: "0",
  }) <= 0) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_AMOUNT,
      field,
      message: `${field} must be greater than zero`,
    })
  }
}

function assertFractionalFeeRate({ value, field }) {
  if (typeof value !== "string") {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE,
      field,
      message: `${field} must be an exact decimal string`,
      cause: new TypeError(`${field} must be an exact decimal string`),
    })
  }
  try {
    assertDecimalString({
      value,
      field,
    })
  } catch (cause) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE,
      field,
      message: `${field} must be a valid fractional fee rate`,
      cause,
    })
  }
  if (compareDecimal({
    left: value,
    right: "0",
  }) < 0 || compareDecimal({
    left: value,
    right: "1",
  }) >= 0) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_FEE_RATE,
      field,
      message: `${field} must be a fractional fee rate from 0 inclusive to 1 exclusive`,
    })
  }
}

/**
 * Validate and freeze the shared fee-rate shape without applying strategy policy.
 *
 * @param {{makerRate: string, takerRate: string}} fees
 * @returns {Readonly<{makerRate: string, takerRate: string}>}
 */
export function normalizeFeeConfiguration(fees) {
  if (!fees || typeof fees !== "object" || Array.isArray(fees)) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.FEES_REQUIRED,
      field: "fees",
      message: "Financial configuration requires fees.makerRate and fees.takerRate",
    })
  }
  const unsupportedField = Object.keys(fees).find((field) =>
    field !== "makerRate" && field !== "takerRate")
  if (unsupportedField !== undefined) {
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.UNSUPPORTED_FEE_FIELD,
      field: `fees.${unsupportedField}`,
      message: "Financial configuration fees supports only makerRate and takerRate",
    })
  }
  assertFractionalFeeRate({
    value: fees.makerRate,
    field: "fees.makerRate",
  })
  assertFractionalFeeRate({
    value: fees.takerRate,
    field: "fees.takerRate",
  })
  return Object.freeze({
    makerRate: fees.makerRate,
    takerRate: fees.takerRate,
  })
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
    throwConfigurationError({
      code: FINANCIAL_CONFIGURATION_ERROR_CODES.INVALID_CONFIGURATION,
      field: "configuration",
      message: "Financial configuration must be an object",
    })
  }
  for (const field of [
    "investment",
    "makerPercent",
    "takerPercent",
    "makerFee",
    "takerFee",
    "amount",
    "feeRate",
  ]) {
    if (Object.hasOwn(configuration, field)) {
      throwConfigurationError({
        code: FINANCIAL_CONFIGURATION_ERROR_CODES.LEGACY_FIELD,
        field,
        message: `Financial configuration uses legacy field ${field}; use the shared financial vocabulary`,
      })
    }
  }
  const { investmentLimit, orderQuantity, fees } = configuration
  assertPositiveAmount({
    value: investmentLimit,
    field: "investmentLimit",
  })
  assertPositiveAmount({
    value: orderQuantity,
    field: "orderQuantity",
  })
  return Object.freeze({
    investmentLimit,
    orderQuantity,
    fees: normalizeFeeConfiguration(fees),
  })
}
