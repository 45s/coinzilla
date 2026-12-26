import { ensure,
  SystemCustomError } from "@coinzilla/utils"

export const CONSERVATIVE_STRATEGY_ERROR_CODES = Object.freeze({
  RECOVERY_FILL_IDENTITY_DUPLICATE: "HARVESTER_CONSERVATIVE_RECOVERY_FILL_IDENTITY_DUPLICATE",
  RECOVERY_CYCLE_OUTCOME_MISMATCH: "HARVESTER_CONSERVATIVE_RECOVERY_CYCLE_OUTCOME_MISMATCH",
  RECOVERY_CYCLE_COMPLETION_FACT_MISSING: "HARVESTER_CONSERVATIVE_RECOVERY_CYCLE_COMPLETION_FACT_MISSING",
  RECOVERY_CYCLE_COMPLETION_FACTS_NOT_ONE_TO_ONE: "HARVESTER_CONSERVATIVE_RECOVERY_CYCLE_COMPLETION_FACTS_NOT_ONE_TO_ONE",
  RECOVERY_CYCLE_NOT_COMPLETED_FACT_MISSING: "HARVESTER_CONSERVATIVE_RECOVERY_CYCLE_NOT_COMPLETED_FACT_MISSING",
  RECOVERY_CYCLE_NOT_COMPLETED_FACTS_NOT_ONE_TO_ONE: "HARVESTER_CONSERVATIVE_RECOVERY_CYCLE_NOT_COMPLETED_FACTS_NOT_ONE_TO_ONE",
  OPERATIONAL_STATE_SEQUENCE_OUT_OF_RANGE: "HARVESTER_CONSERVATIVE_OPERATIONAL_STATE_SEQUENCE_OUT_OF_RANGE",
  SUBMISSION_BLOCKER_EXPLANATION_MISSING: "HARVESTER_CONSERVATIVE_SUBMISSION_BLOCKER_EXPLANATION_MISSING",
  SHUTDOWN_SAFETY_UNPROVEN: "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN",
  SHUTDOWN_SAFETY_AUDIT_FAILED: "HARVESTER_CONSERVATIVE_SHUTDOWN_SAFETY_AUDIT_FAILED",
})

const ALLOWED_CODES = Object.values(CONSERVATIVE_STRATEGY_ERROR_CODES)

/** A typed failure owned by the Conservative strategy bounded context. */
export class ConservativeStrategyError extends SystemCustomError {
  constructor({ code,
    message,
    context = {},
    cause } = {}) {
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
    this.name = "ConservativeStrategyError"
  }
}

export function createConservativeStrategyError({ code,
  message,
  context = {},
  cause } = {}) {
  return new ConservativeStrategyError({
    code,
    message,
    context,
    ...(cause === undefined ? {} : { cause }),
  })
}
