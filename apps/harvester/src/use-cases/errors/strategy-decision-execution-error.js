import { ensure, SystemCustomError } from "@coinzilla/utils"

export const STRATEGY_DECISION_EXECUTION_ERROR_CODES = Object.freeze({
  PENDING_ORDER_OWNERSHIP_CONFLICT: "HARVESTER_PENDING_ORDER_OWNERSHIP_CONFLICT",
  BROKER_ACKNOWLEDGEMENT_CLIENT_ORDER_ID_MISMATCH: "HARVESTER_BROKER_ACKNOWLEDGEMENT_CLIENT_ORDER_ID_MISMATCH",
  DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED: "HARVESTER_DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED",
  DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED: "HARVESTER_DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED",
})

const ALLOWED_CODES = Object.values(STRATEGY_DECISION_EXECUTION_ERROR_CODES)

export class StrategyDecisionExecutionError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    ensure.oneOf({ value: code,
values: ALLOWED_CODES,
name: "code" })
    ensure.nonEmptyString({ value: message,
name: "message" })
    ensure.plainObject({ value: context,
name: "context" })
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "StrategyDecisionExecutionError"
  }
}
