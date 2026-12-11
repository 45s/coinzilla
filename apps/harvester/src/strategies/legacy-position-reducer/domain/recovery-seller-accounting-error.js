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
})

// Historical error-code API compatibility; the RS_* persisted values remain stable.
export const RECOVERY_SELLER_ACCOUNTING_ERROR_CODES =
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES

const ALLOWED_CODES = Object.values(LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES)

/**
 * Typed failure for Legacy Position Reducer accounting, ownership and durable reservation boundaries.
 *
 * @extends {SystemCustomError}
 */
export function createLegacyPositionReducerAccountingError({
  reason,
  message,
  context = {},
} = {}) {
  const code = LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES[reason]
  if (code === undefined) {
    throw new TypeError(`Unknown Legacy Position Reducer accounting error reason: ${reason}`)
  }
  return new LegacyPositionReducerAccountingError({
    code,
    message,
    context,
  })
}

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

// Historical source-level API compatibility; persisted identity is normalized separately.
export { LegacyPositionReducerAccountingError as RecoverySellerAccountingError }
