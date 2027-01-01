import { ensure, SystemCustomError } from "@coinzilla/utils"

/** Stable machine-readable failure codes for Legacy Position Reducer order transitions. */
export const LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES = Object.freeze({
  BUY_TERMINAL_PARTIAL_FILL: "HARVESTER_RS_BUY_TERMINAL_PARTIAL_FILL",
  BUY_POLICY_EVALUATION_FAILED: "HARVESTER_LPR_BUY_POLICY_EVALUATION_FAILED",
  SELL_POLICY_EVALUATION_FAILED: "HARVESTER_LPR_SELL_POLICY_EVALUATION_FAILED",
  MULTIPLE_ACTIVE_SELLS: "HARVESTER_RS_MULTIPLE_ACTIVE_SELLS",
  TERMINAL_SELL_RECONCILIATION_MISSING: "HARVESTER_RS_TERMINAL_SELL_RECONCILIATION_MISSING",
  SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE: "HARVESTER_RS_SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE",
  SELL_UNKNOWN_RECONCILIATION_FAILED: "HARVESTER_RS_SELL_UNKNOWN_RECONCILIATION_FAILED",
  SELL_UNKNOWN_RECONCILIATION_INCOMPLETE: "HARVESTER_RS_SELL_UNKNOWN_RECONCILIATION_INCOMPLETE",
  SELL_TARGET_PREVIEW_UNAVAILABLE: "HARVESTER_RS_SELL_TARGET_PREVIEW_UNAVAILABLE",
  SELL_TARGET_PREVIEW_FAILED: "HARVESTER_RS_SELL_TARGET_PREVIEW_FAILED",
  SELL_RECONCILIATION_ACCOUNT_REFRESH_FAILED: "HARVESTER_RS_SELL_RECONCILIATION_ACCOUNT_REFRESH_FAILED",
  SELL_TARGET_INELIGIBLE: "HARVESTER_RS_SELL_TARGET_INELIGIBLE",
  STOP_WORKFLOW_UNAVAILABLE: "HARVESTER_RS_STOP_WORKFLOW_UNAVAILABLE",
  STOP_ACKNOWLEDGEMENT_NOT_DURABLE: "HARVESTER_LPR_STOP_NOT_DURABLE",
  SELL_SUBMISSION_INTENT_NOT_DURABLE: "HARVESTER_RS_SELL_SUBMISSION_INTENT_NOT_DURABLE",
  SELL_SUBMISSION_RESERVATION_NOT_DURABLE: "HARVESTER_RS_SELL_SUBMISSION_RESERVATION_NOT_DURABLE",
  SELL_SUBMISSION_OWNERSHIP_INVALID: "HARVESTER_RS_SELL_SUBMISSION_OWNERSHIP_INVALID",
  SELL_POLICY_INPUT_INVALID: "HARVESTER_LPR_SELL_POLICY_INPUT_INVALID",
  SELL_POLICY_TRADING_RULES_UNAVAILABLE: "HARVESTER_LPR_SELL_POLICY_TRADING_RULES_UNAVAILABLE",
  SELL_POLICY_EXCHANGE_FILTER_INVALID: "HARVESTER_LPR_SELL_POLICY_EXCHANGE_FILTER_INVALID",
  SELL_POLICY_COMMISSION_POLICY_UNSUPPORTED: "HARVESTER_LPR_SELL_POLICY_COMMISSION_POLICY_UNSUPPORTED",
  SELL_DECISION_EXPLANATION_MISSING: "HARVESTER_LPR_SELL_DECISION_EXPLANATION_MISSING",
  SUBMISSION_DEFERRAL_EXPLANATION_MISSING: "HARVESTER_LPR_SUBMISSION_DEFERRAL_EXPLANATION_MISSING",
  STOP_RAISED_FACT_INVALID: "HARVESTER_LPR_STOP_RAISED_FACT_INVALID",
  STOP_RESOLUTION_PROVENANCE_AMBIGUOUS: "HARVESTER_LPR_STOP_RESOLUTION_PROVENANCE_AMBIGUOUS",
  SELL_RESERVATION_ALLOCATOR_UNAVAILABLE: "HARVESTER_RS_SELL_RESERVATION_ALLOCATOR_UNAVAILABLE",
  SELL_SUBMISSION_STOP_ACK_NOT_DURABLE: "HARVESTER_RS_SELL_SUBMISSION_STOP_ACK_NOT_DURABLE",
  SUBMISSION_ACTION_INVALID: "HARVESTER_LPR_SUBMISSION_ACTION_INVALID",
  SELL_ALLOCATION_PLAN_INVALID: "HARVESTER_LPR_SELL_ALLOCATION_PLAN_INVALID",
  SELL_REJECTION_CLEANUP_NOT_DURABLE: "HARVESTER_LPR_SELL_REJECTION_CLEANUP_NOT_DURABLE",
  SUBMISSION_DEFERRED_BEFORE_BROKER: "HARVESTER_LPR_SUBMISSION_DEFERRED_BEFORE_BROKER",
  SUBMISSION_DEFERRED_CLEANUP_NOT_CONFIRMED: "HARVESTER_LPR_SUBMISSION_DEFERRED_CLEANUP_NOT_CONFIRMED",
})

const ALLOWED_CODES = Object.values(LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES)

/**
 * Typed failure for Legacy Position Reducer ownership, transition and durable-acknowledgement boundaries.
 *
 * @extends {SystemCustomError}
 */
export class LegacyPositionReducerTransitionError extends SystemCustomError {
  /**
   * @param {object} options
   * @param {string} options.message - Safe, actionable failure description.
   * @param {string} options.code - Registered Legacy Position Reducer transition code.
   * @param {string} [options.symbol] - Public affected market symbol.
   * @param {string} [options.stage] - Stable lifecycle stage.
   * @param {string} [options.operation] - Failing application operation.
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
    const errorContext = {
      ...context,
      ...(operation ? { operation } : {}),
      ...(stage ? { stage } : {}),
      ...(symbol ? { marketSymbol: symbol } : {}),
    }
    super(message, {
      code,
      context: errorContext,
      ...(cause === undefined ? {} : { cause }),
      retryable,
    })
    this.name = "LegacyPositionReducerTransitionError"
  }
}

/**
 * Failure raised when the durable Legacy Position Reducer STOP acknowledgement is absent.
 *
 * @extends {LegacyPositionReducerTransitionError}
 */
export class LegacyPositionReducerStopAcknowledgementError extends LegacyPositionReducerTransitionError {
  /**
   * @param {object} options
   * @param {string} [options.symbol] - Public affected market symbol.
   * @param {Error} [options.cause] - Original STOP persistence failure.
   */
  constructor({ symbol, cause } = {}) {
    const marketSymbol = typeof symbol === "string" && symbol.trim() ? symbol : "unknown"
    super({
      message: `Legacy Position Reducer STOP was not durably acknowledged for ${marketSymbol}`,
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_ACKNOWLEDGEMENT_NOT_DURABLE,
      symbol: marketSymbol,
      stage: "LPR_SELL_TARGET_STOP",
      operation: "latchLegacyPositionReducerStop",
      cause,
      retryable: false,
    })
    this.name = "LegacyPositionReducerStopAcknowledgementError"
  }
}

/**
 * Failure raised when the pure LPR BUY policy cannot evaluate its supplied
 * market, Position, order or readiness snapshot.
 *
 * @extends {LegacyPositionReducerTransitionError}
 */
export class LegacyPositionReducerBuyPolicyEvaluationError extends LegacyPositionReducerTransitionError {
  /**
   * @param {object} options
   * @param {string} [options.symbol] - Affected market symbol.
   * @param {Error} options.cause - Original policy validation or calculation failure.
   */
  constructor({ symbol, cause } = {}) {
    super({
      message: "Legacy Position Reducer BUY policy evaluation failed and was blocked safely",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.BUY_POLICY_EVALUATION_FAILED,
      symbol,
      stage: "BUY_POLICY_EVALUATION",
      operation: "evaluateLegacyPositionReducerBuyDecision",
      cause,
      retryable: false,
    })
    this.name = "LegacyPositionReducerBuyPolicyEvaluationError"
  }
}

/**
 * Failure raised when the pure LPR SELL policy cannot evaluate its supplied
 * market, recovery Position, exchange-rule or profitability snapshot.
 *
 * @extends {LegacyPositionReducerTransitionError}
 */
export class LegacyPositionReducerSellPolicyEvaluationError extends LegacyPositionReducerTransitionError {
  /**
   * @param {object} options
   * @param {string} [options.symbol] - Affected market symbol.
   * @param {Error} options.cause - Original policy validation or calculation failure.
   */
  constructor({ symbol, cause } = {}) {
    super({
      message: "Legacy Position Reducer SELL policy evaluation failed and was blocked safely",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_POLICY_EVALUATION_FAILED,
      symbol,
      stage: "SELL_POLICY_EVALUATION",
      operation: "evaluateLegacyPositionReducerSellDecision",
      cause,
      retryable: false,
    })
    this.name = "LegacyPositionReducerSellPolicyEvaluationError"
  }
}
