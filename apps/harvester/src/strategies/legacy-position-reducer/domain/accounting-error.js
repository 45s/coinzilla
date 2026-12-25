import { ensure, SystemCustomError } from "@coinzilla/utils"

export const LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES = Object.freeze({
  RECONCILIATION_INVALID: "RS_MIXED_SELL_RECONCILIATION_INVALID",
  RECONCILIATION_MISSING: "RS_MIXED_SELL_RECONCILIATION_MISSING",
  OWNERSHIP_MISSING: "RS_MIXED_SELL_OWNERSHIP_MISSING",
  RESERVATION_CONFLICT: "RS_MIXED_SELL_RESERVATION_CONFLICT",
  RESERVATION_MISSING: "RS_MIXED_SELL_RESERVATION_MISSING",
  ACCOUNTING_NOT_COMMITTED: "RS_MIXED_SELL_ACCOUNTING_NOT_COMMITTED",
  DURABLE_FACT_REQUIRED: "RS_MIXED_SELL_DURABLE_FACT_REQUIRED",
  DURABLE_FACT_COMMIT_FAILED: "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED",
  DUPLICATE_TERMINAL_BOUNDARY_CONFLICT: "RS_MIXED_SELL_DUPLICATE_TERMINAL_BOUNDARY_CONFLICT",
  POSITION_AMOUNT_INVALID: "HARVESTER_LPR_POSITION_AMOUNT_INVALID",
  POSITION_QUANTITY_OUT_OF_RANGE: "HARVESTER_LPR_POSITION_QUANTITY_OUT_OF_RANGE",
  POSITION_AVERAGE_COST_MISMATCH: "HARVESTER_LPR_POSITION_AVERAGE_COST_MISMATCH",
  FILL_IDENTITY_INVALID: "HARVESTER_LPR_FILL_IDENTITY_INVALID",
  ACCOUNTING_TOTALS_INVALID: "HARVESTER_LPR_ACCOUNTING_TOTALS_INVALID",
  REALIZED_PROFIT_MISMATCH: "HARVESTER_LPR_REALIZED_PROFIT_MISMATCH",
  POSITION_RECORD_INVALID: "HARVESTER_LPR_POSITION_RECORD_INVALID",
  DUPLICATE_MARKET_POSITION: "HARVESTER_LPR_DUPLICATE_MARKET_POSITION",
  POSITION_NOT_CONFIGURED: "HARVESTER_LPR_POSITION_NOT_CONFIGURED",
  PORTFOLIO_SNAPSHOT_MISMATCH: "HARVESTER_LPR_PORTFOLIO_SNAPSHOT_MISMATCH",
  PROJECTION_INTENT_MISMATCH: "HARVESTER_LPR_PROJECTION_INTENT_MISMATCH",
  STOP_RESOLUTION_METADATA_INVALID: "HARVESTER_LPR_STOP_RESOLUTION_METADATA_INVALID",
  STOP_OPERATOR_IDENTITY_INVALID: "HARVESTER_LPR_STOP_OPERATOR_IDENTITY_INVALID",
  STOP_RESOLUTION_OWNER_INVALID: "HARVESTER_LPR_STOP_RESOLUTION_OWNER_INVALID",
  STOP_OPERATOR_METADATA_REQUIRED: "HARVESTER_LPR_STOP_OPERATOR_METADATA_REQUIRED",
  SUBMISSION_INTENT_OWNERSHIP_INVALID: "HARVESTER_LPR_SUBMISSION_INTENT_OWNERSHIP_INVALID",
  EXECUTION_FILL_WITHOUT_INTENT: "HARVESTER_LPR_EXECUTION_FILL_WITHOUT_INTENT",
  EXECUTION_FILL_ACKNOWLEDGEMENT_MISMATCH: "HARVESTER_LPR_EXECUTION_FILL_ACKNOWLEDGEMENT_MISMATCH",
  DUPLICATE_CYCLE_FILL: "HARVESTER_LPR_DUPLICATE_CYCLE_FILL",
  STOP_PROVENANCE_AMBIGUOUS: "HARVESTER_LPR_STOP_PROVENANCE_AMBIGUOUS",
})

// RS_* values are stable persisted error codes; they do not identify a strategy.
const ALLOWED_CODES = Object.values(LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES)

/**
 * Typed failure for Legacy Position Reducer accounting, ownership and durable reservation boundaries.
 *
 * @extends {SystemCustomError}
 */
export class LegacyPositionReducerAccountingError extends SystemCustomError {
  /**
   * @param {object} options
   * @param {string} options.code - Registered Legacy Position Reducer accounting failure code.
   * @param {string} options.message - Safe, actionable failure description.
   * @param {object} [options.context] - Bounded scalar diagnostic context.
   * @param {Error} [options.cause] - Original lower-level failure.
   */
  constructor({
    code,
    message,
    context = {},
    cause,
  } = {}) {
    ensure.oneOf({
      value: code,
      values: ALLOWED_CODES,
      name: "code",
    })
    ensure.nonEmptyString({
      value: message,
      name: "message",
    })
    ensure.plainObject({
      value: context,
      name: "context",
    })
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

export function createLegacyPositionReducerAccountingError({
  reason,
  message,
  context = {},
  cause,
} = {}) {
  const code = LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES[reason]
  if (code === undefined) {
    throw new TypeError(`Unknown Legacy Position Reducer accounting error reason: ${reason}`)
  }
  return new LegacyPositionReducerAccountingError({
    code,
    message,
    context,
    ...(cause === undefined ? {} : { cause }),
  })
}

