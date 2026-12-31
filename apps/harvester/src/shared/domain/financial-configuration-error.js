import { ensure, SystemCustomError } from "@coinzilla/utils"

export const FINANCIAL_CONFIGURATION_ERROR_CODES = Object.freeze({
  INVALID_CONFIGURATION: "HARVESTER_FINANCIAL_CONFIGURATION_INVALID_CONFIGURATION",
  LEGACY_FIELD: "HARVESTER_FINANCIAL_CONFIGURATION_LEGACY_FIELD",
  FEES_REQUIRED: "HARVESTER_FINANCIAL_CONFIGURATION_FEES_REQUIRED",
  UNSUPPORTED_FEE_FIELD: "HARVESTER_FINANCIAL_CONFIGURATION_UNSUPPORTED_FEE_FIELD",
  INVALID_AMOUNT: "HARVESTER_FINANCIAL_CONFIGURATION_INVALID_AMOUNT",
  INVALID_FEE_RATE: "HARVESTER_FINANCIAL_CONFIGURATION_INVALID_FEE_RATE",
})

const ALLOWED_CODES = Object.values(FINANCIAL_CONFIGURATION_ERROR_CODES)

/** A typed failure owned by Harvester's shared financial configuration contract. */
export class HarvesterFinancialConfigurationError extends SystemCustomError {
  constructor({ code, message, field, cause } = {}) {
    ensure.oneOf({
      value: code,
      values: ALLOWED_CODES,
      name: "code",
    })
    ensure.nonEmptyString({
      value: message,
      name: "message",
    })
    super(message, {
      code,
      context: field === undefined ? {} : { field },
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "HarvesterFinancialConfigurationError"
  }
}

export function createFinancialConfigurationError(options) {
  return new HarvesterFinancialConfigurationError(options)
}
