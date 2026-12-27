import { ensure, SystemCustomError } from "@coinzilla/utils"

export const CONSERVATIVE_DURABLE_INTENT_ERROR_CODES = Object.freeze({
  EVENT_PUBLICATION_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_EVENT_PUBLICATION_FAILED",
  ASYNC_PUBLICATION_NOT_ALLOWED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_ASYNC_PUBLICATION_NOT_ALLOWED",
  JOURNAL_FLUSH_UNAVAILABLE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_UNAVAILABLE",
  JOURNAL_FLUSH_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_FAILED",
  JOURNAL_ACKNOWLEDGEMENT_MISSING: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_ACKNOWLEDGEMENT_MISSING",
  OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED",
  OPERATIONAL_STATE_INTENT_NOT_DURABLE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_NOT_DURABLE",
  OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED",
  OPERATIONAL_STATE_OUTCOME_NOT_DURABLE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_OUTCOME_NOT_DURABLE",
  SAFETY_PAUSE_FACT_NOT_DURABLE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_FACT_NOT_DURABLE",
  SAFETY_PAUSE_EVENT_PUBLISHER_UNAVAILABLE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_PUBLISHER_UNAVAILABLE",
  SAFETY_PAUSE_EVENT_INVALID: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_INVALID",
  SAFETY_PAUSE_EVENT_PUBLICATION_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_PUBLICATION_FAILED",
  SAFETY_PAUSE_EVENT_NOT_ACKNOWLEDGED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_NOT_ACKNOWLEDGED",
  BROKER_CANCELLATION_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_FAILED",
  BROKER_CANCELLATION_OUTCOME_UNCONFIRMED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_OUTCOME_UNCONFIRMED",
  BROKER_CANCELLATION_NOT_SENT: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_NOT_SENT",
  REGISTRY_RECONCILIATION_FAILED: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_REGISTRY_RECONCILIATION_FAILED",
  BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE: "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE",
})

const ALLOWED_CODES = Object.values(CONSERVATIVE_DURABLE_INTENT_ERROR_CODES)

/**
 * Identifies a Conservative lifecycle intent that could not be durably published.
 * The original lower-level failure remains available as cause; context is safe
 * scalar operation identity, not the full lifecycle payload.
 */
export class ConservativeDurableIntentPublicationError extends SystemCustomError {
  constructor({
    code,
    message,
    context = {},
    reasonCode,
    explanation,
    cause,
  } = {}) {
    ensure.oneOf({ value: code,
values: ALLOWED_CODES,
name: "code" })
    ensure.nonEmptyString({ value: message,
name: "message" })
    ensure.plainObject({ value: context,
name: "context" })
    if (explanation !== undefined) {
      ensure.nonEmptyString({ value: explanation,
name: "explanation" })
      if (!explanation.startsWith("REASON: ")) {
        throw new TypeError("explanation must start with REASON:")
      }
    }
    if (reasonCode !== undefined) {
      ensure.nonEmptyString({ value: reasonCode,
name: "reasonCode" })
    }

    super(message, {
      code,
      context: {
        ...context,
        ...(reasonCode === undefined ? {} : { reasonCode }),
        ...(explanation === undefined ? {} : { explanation }),
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "ConservativeDurableIntentPublicationError"
    if (reasonCode !== undefined) {
      this.reasonCode = reasonCode
    }
    if (explanation !== undefined) {
      this.explanation = explanation
    }
  }
}

export function createConservativeDurableIntentPublicationError(input = {}) {
  return new ConservativeDurableIntentPublicationError(input)
}
