import { ensure, SystemCustomError } from "@coinzilla/utils"

export const JOURNAL_PROJECTION_ERROR_CODES = Object.freeze({
  JOURNAL_RECOVERY_INVALID: "HARVESTER_JOURNAL_RECOVERY_INVALID",
  SESSION_LIFECYCLE_INVALID: "HARVESTER_JOURNAL_SESSION_LIFECYCLE_INVALID",
  ACCOUNT_SNAPSHOT_INVALID: "HARVESTER_JOURNAL_ACCOUNT_SNAPSHOT_INVALID",
  FILL_IDENTITY_INVALID: "HARVESTER_JOURNAL_FILL_IDENTITY_INVALID",
  OPEN_ORDER_SNAPSHOT_INVALID: "HARVESTER_JOURNAL_OPEN_ORDER_SNAPSHOT_INVALID",
  ORDER_LIFECYCLE_INVALID: "HARVESTER_JOURNAL_ORDER_LIFECYCLE_INVALID",
  RECOVERY_CYCLE_INVALID: "HARVESTER_JOURNAL_RECOVERY_CYCLE_INVALID",
  INVARIANT_VIOLATION: "HARVESTER_JOURNAL_PROJECTION_INVARIANT_VIOLATION",
})

const ALLOWED_CODES = Object.values(JOURNAL_PROJECTION_ERROR_CODES)

/** Typed failure for an invalid or contradictory Harvester Journal projection. */
export class JournalProjectionError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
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
    this.name = "JournalProjectionError"
  }
}
