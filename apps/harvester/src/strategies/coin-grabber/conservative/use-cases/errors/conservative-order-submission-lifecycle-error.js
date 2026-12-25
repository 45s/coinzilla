import { ensure, SystemCustomError } from "@coinzilla/utils"

export const CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES = Object.freeze({
  PENDING_ORDER_OWNERSHIP_NOT_RETAINED: "HARVESTER_CONSERVATIVE_PENDING_ORDER_OWNERSHIP_NOT_RETAINED",
  BROKER_ACKNOWLEDGED_ORDER_UNREGISTERED: "HARVESTER_CONSERVATIVE_BROKER_ACKNOWLEDGED_ORDER_UNREGISTERED",
  DEFERRED_PENDING_ORDER_REMOVAL_FORBIDDEN: "HARVESTER_CONSERVATIVE_DEFERRED_PENDING_ORDER_REMOVAL_FORBIDDEN",
  REJECTED_PENDING_ORDER_RELEASE_FAILED: "HARVESTER_CONSERVATIVE_REJECTED_PENDING_ORDER_RELEASE_FAILED",
  DEFINITE_REJECTION_PENDING_ORDER_REMOVAL_FORBIDDEN: "HARVESTER_CONSERVATIVE_DEFINITE_REJECTION_PENDING_ORDER_REMOVAL_FORBIDDEN",
  VALIDATION_FAILURE_DETAIL_MISSING: "HARVESTER_CONSERVATIVE_VALIDATION_FAILURE_DETAIL_MISSING",
})

const ALLOWED_CODES = Object.values(CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES)

export class ConservativeOrderSubmissionLifecycleError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    ensure.oneOf({ value: code, values: ALLOWED_CODES, name: "code" })
    ensure.nonEmptyString({ value: message, name: "message" })
    ensure.plainObject({ value: context, name: "context" })
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "ConservativeOrderSubmissionLifecycleError"
  }
}

export function createConservativeOrderSubmissionLifecycleError({ code, message, context = {}, cause } = {}) {
  return new ConservativeOrderSubmissionLifecycleError({
    code,
    message,
    context,
    ...(cause === undefined ? {} : { cause }),
  })
}
