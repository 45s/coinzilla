import { ensure, SystemCustomError } from "@coinzilla/utils"

/** Stable machine-readable failure codes for Recovery SELL cancellation and reconciliation. */
export const RECOVERY_SELL_CANCELLATION_ERROR_CODES = Object.freeze({
  INTENT_NOT_DURABLE: "HARVESTER_RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE",
  BROKER_CANCEL_NOT_CANONICAL: "HARVESTER_RECOVERY_SELL_CANCEL_NOT_CANONICAL",
  CYCLE_COMPLETION_EVALUATION_FAILED: "HARVESTER_RECOVERY_SELL_CYCLE_COMPLETION_EVALUATION_FAILED",
  CYCLE_COMPLETION_BLOCKED: "HARVESTER_RECOVERY_SELL_CYCLE_COMPLETION_BLOCKED",
  FILLED_QUANTITY_MISMATCH: "HARVESTER_RECOVERY_SELL_FILLED_QUANTITY_MISMATCH",
  TERMINAL_STATE_CHANGED: "HARVESTER_RECOVERY_SELL_TERMINAL_STATE_CHANGED",
  CANONICAL_ORDER_UNAVAILABLE: "HARVESTER_RECOVERY_SELL_CANONICAL_ORDER_UNAVAILABLE",
  CANONICAL_ORDER_IDENTITY_MISMATCH: "HARVESTER_RECOVERY_SELL_CANONICAL_ORDER_IDENTITY_MISMATCH",
  CANONICAL_ORDER_STALE: "HARVESTER_RECOVERY_SELL_CANONICAL_ORDER_STALE",
  ORDER_NOT_REGISTERED: "HARVESTER_RECOVERY_SELL_ORDER_NOT_REGISTERED",
  CANCELLATION_UNCONFIRMED: "HARVESTER_RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
  TERMINAL_QUANTITY_MISMATCH: "HARVESTER_RECOVERY_SELL_TERMINAL_QUANTITY_MISMATCH",
  UNKNOWN_ORDER_LOOKUP_UNAVAILABLE: "HARVESTER_RECOVERY_SELL_UNKNOWN_LOOKUP_UNAVAILABLE",
  UNKNOWN_ORDER_IDENTITY_MISMATCH: "HARVESTER_RECOVERY_SELL_UNKNOWN_IDENTITY_MISMATCH",
  BROKER_ID_ATTACHMENT_FAILED: "HARVESTER_RECOVERY_SELL_BROKER_ID_ATTACHMENT_FAILED",
  CANONICAL_ORDER_UPDATE_FAILED: "HARVESTER_RECOVERY_SELL_CANONICAL_UPDATE_FAILED",
  UNKNOWN_ORDER_STATUS: "HARVESTER_RECOVERY_SELL_UNKNOWN_ORDER_STATUS",
  ACTIVE_FILL_RECONCILIATION_UNAVAILABLE: "HARVESTER_RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION_UNAVAILABLE",
  ACTIVE_FILL_RECONCILIATION_ORDER_MISSING: "HARVESTER_RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION_ORDER_MISSING",
  ACTIVE_FILL_RECONCILIATION_STATE_UNRESOLVED: "HARVESTER_RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION_STATE_UNRESOLVED",
  OWNERSHIP_UNAVAILABLE: "HARVESTER_RECOVERY_SELL_OWNERSHIP_UNAVAILABLE",
})

const ALLOWED_CODES = Object.values(RECOVERY_SELL_CANCELLATION_ERROR_CODES)

/**
 * Typed failure for the shared Recovery SELL cancellation and canonical-state boundary.
 *
 * @extends {SystemCustomError}
 */
export class RecoverySellCancellationError extends SystemCustomError {
  /**
   * @param {object} options
   * @param {string} options.message - Safe, actionable failure description.
   * @param {string} options.code - Registered Recovery SELL cancellation code.
   * @param {string} [options.symbol] - Public affected market symbol.
   * @param {string} [options.stage] - Stable cancellation/reconciliation stage.
   * @param {string} [options.operation] - Failing application operation.
   * @param {object} [options.order] - Owned order; only public client/broker IDs are retained.
   * @param {object} [options.context] - Bounded scalar diagnostic context.
   * @param {Error} [options.cause] - Original lower-level failure.
   * @param {boolean} [options.retryable=false] - Whether the owning workflow may safely retry.
   */
  constructor({
    message,
    code,
    symbol,
    stage,
    operation,
    order,
    context = {},
    cause,
    retryable = false,
  } = {}) {
    ensure.nonEmptyString({
      value: message,
      name: "message",
    })
    ensure.oneOf({
      value: code,
      values: ALLOWED_CODES,
      name: "code",
    })
    ensure.plainObject({
      value: context,
      name: "context",
    })
    const orderContext = order ? {
      ...(order.clientOrderId ? { clientOrderId: order.clientOrderId } : {}),
      ...(order.brokerOrderId ? { brokerOrderId: order.brokerOrderId } : {}),
    } : {}
    super(message, {
      code,
      context: {
        ...orderContext,
        ...context,
        ...(symbol ? { marketSymbol: symbol } : {}),
        ...(stage ? { stage } : {}),
        ...(operation ? { operation } : {}),
      },
      ...(cause === undefined ? {} : { cause }),
      retryable,
    })
    this.name = "RecoverySellCancellationError"
  }
}
